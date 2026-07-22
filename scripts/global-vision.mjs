/**
 * Global Vision
 *
 * Applica un tetto massimo al raggio visivo di TUTTI i token di una scena.
 * Il limite e' un cap, non una sostituzione: un token con vista 6 m resta a 6 m,
 * un token con scurovisione 18 m viene ridotto al valore della scena.
 *
 * Il cap agisce su due livelli, entrambi necessari:
 *
 *  1) TokenDocument  -> sight.range e il range di ogni detection mode.
 *     Determina se un token *vede un altro token*.
 *
 *  2) PointVisionSource -> raggio del poligono di line-of-sight.
 *     Determina quanta *mappa* viene rivelata e illuminata. Senza questo,
 *     un'area illuminata oltre il cap resterebbe visibile pur non mostrando i token.
 *
 * I prototype token non vengono mai toccati: PrototypeToken non e' un TokenDocument
 * e non ha una scena come parent, quindi non entra mai nel clamp.
 */

const MODULE_ID = "global-vision";

/* -------------------------------------------- */
/*  Lettura configurazione                       */
/* -------------------------------------------- */

/**
 * Restituisce il cap configurato su una scena, in unita' di distanza (es. metri).
 * @param {Scene|null} scene
 * @returns {number|null} Il cap, oppure null se non attivo / non valido.
 */
function getSceneCap(scene) {
  const flags = scene?.flags?.[MODULE_ID];
  if (!flags?.enabled) return null;
  const range = Number(flags.range);
  if (!Number.isFinite(range) || range < 0) return null;
  return range;
}

/**
 * La scena a cui appartiene un token. Per i token piazzati e' sempre il parent
 * del documento; il fallback su canvas.scene copre i token di anteprima.
 * @param {TokenDocument|null} doc
 * @returns {Scene|null}
 */
function getTokenScene(doc) {
  return doc?.parent ?? null;
}

/* -------------------------------------------- */
/*  1) Clamp sui dati del token                  */
/* -------------------------------------------- */

/**
 * Limita sight.range e i range delle detection mode di un token preparato.
 *
 * Nota su `range: null`: in v13 significa "illimitato" (e' il default di
 * lightPerception). Con il cap attivo diventa il cap stesso, altrimenti un token
 * senza scurovisione continuerebbe a vedere all'infinito ogni area illuminata.
 *
 * Nota sulla idempotenza: i valori preparati sopravvivono tra un prepareData() e
 * l'altro, quindi Math.min verrebbe riapplicato sul valore gia' ridotto. E'
 * innocuo (min e' idempotente) finche' il cap non *aumenta*; per quel caso
 * sight.range viene riletto da _source e su updateScene forziamo un reset().
 *
 * @param {TokenDocument} doc
 */
function clampTokenDocument(doc) {
  const cap = getSceneCap(getTokenScene(doc));
  if (cap === null) return;
  if (!doc.sight?.enabled) return;

  // Rileggo dalla sorgente: immune a un clamp precedente ancora in memoria.
  const baseRange = doc._source?.sight?.range;
  doc.sight.range = Number.isFinite(baseRange) ? Math.min(baseRange, cap) : cap;

  for (const mode of doc.detectionModes ?? []) {
    if (!mode) continue;
    const range = mode.range;
    // null/undefined/Infinity = illimitato -> diventa il cap.
    mode.range = Number.isFinite(range) ? Math.min(range, cap) : cap;
  }
}

/* -------------------------------------------- */
/*  2) Clamp sul poligono di visione             */
/* -------------------------------------------- */

/**
 * Limita il raggio del poligono di line-of-sight della vision source.
 * Di base Foundry usa canvas.dimensions.maxR (LOS illimitata) e lascia che siano
 * le detection mode a filtrare: qui invece tagliamo direttamente il poligono,
 * cosi' anche la mappa oltre il cap resta inesplorata e non illuminata.
 *
 * @param {object} config Config del poligono restituita dal metodo originale.
 * @param {PointVisionSource} source
 * @returns {object}
 */
function clampPolygonConfig(config, source) {
  const token = source?.object;
  const cap = getSceneCap(getTokenScene(token?.document));
  if (cap === null) return config;

  // getLightRadius applica anche il padding del raggio esterno del token,
  // coerente con il modo in cui Foundry converte le altre distanze.
  const capPixels =
    typeof token?.getLightRadius === "function"
      ? token.getLightRadius(cap)
      : cap * (canvas?.dimensions?.distancePixels ?? 1);

  if (!Number.isFinite(capPixels)) return config;

  // Se la sorgente e' disabilitata il raggio e' 0: Math.min lo preserva.
  config.radius = Number.isFinite(config.radius)
    ? Math.min(config.radius, capPixels)
    : capPixels;

  return config;
}

/* -------------------------------------------- */
/*  Registrazione delle patch                    */
/* -------------------------------------------- */

/**
 * Registra un wrapper via libWrapper se disponibile, altrimenti applica una
 * patch manuale sul prototype. libWrapper e' preferibile perche' convive con
 * altri moduli che toccano la stessa vista.
 *
 * @param {object} proto      Prototype da patchare (fallback manuale).
 * @param {string} method     Nome del metodo.
 * @param {string} path       Percorso in stile libWrapper.
 * @param {Function} handler  (risultatoOriginale, this) => nuovoRisultato
 */
function patchAfter(proto, method, path, handler) {
  if (!proto) {
    console.error(`${MODULE_ID} | Prototype non disponibile per ${path}`);
    return;
  }

  const useLibWrapper =
    game.modules.get("lib-wrapper")?.active &&
    (typeof libWrapper === "function" || typeof libWrapper === "object");

  if (useLibWrapper) {
    libWrapper.register(
      MODULE_ID,
      path,
      function (wrapped, ...args) {
        return handler(wrapped.apply(this, args), this);
      },
      "WRAPPER",
    );
    return;
  }

  const original = proto[method];
  if (typeof original !== "function") {
    console.error(`${MODULE_ID} | Metodo non trovato: ${path}`);
    return;
  }
  proto[method] = function (...args) {
    return handler(original.apply(this, args), this);
  };
}

Hooks.once("init", () => {
  const TokenDocumentClass = CONFIG.Token?.documentClass;
  // Nelle versioni recenti la classe e' esposta qui; il fallback copre eventuali
  // rinomine mantenendo attivo almeno il clamp sui dati del token.
  const VisionSourceClass =
    CONFIG.Canvas?.visionSourceClass ??
    foundry.canvas?.sources?.PointVisionSource;

  patchAfter(
    TokenDocumentClass?.prototype,
    "prepareDerivedData",
    "CONFIG.Token.documentClass.prototype.prepareDerivedData",
    (result, doc) => {
      clampTokenDocument(doc);
      return result;
    },
  );

  patchAfter(
    VisionSourceClass?.prototype,
    "_getPolygonConfiguration",
    "CONFIG.Canvas.visionSourceClass.prototype._getPolygonConfiguration",
    (config, source) => clampPolygonConfig(config, source),
  );
});

/* -------------------------------------------- */
/*  Aggiornamento al cambio di configurazione    */
/* -------------------------------------------- */

Hooks.on("updateScene", (scene, changes) => {
  if (!foundry.utils.hasProperty(changes, `flags.${MODULE_ID}`)) return;
  if (scene.id !== canvas?.scene?.id) return;

  // reset() ricostruisce i dati da _source prima di ri-applicare il clamp:
  // indispensabile quando il cap viene alzato o disattivato.
  for (const token of scene.tokens) token.reset();

  canvas.perception.update({
    initializeVision: true,
    refreshVision: true,
    refreshLighting: true,
  });
});

/* -------------------------------------------- */
/*  UI nella scheda Lighting della scena        */
/* -------------------------------------------- */

/**
 * Id della PART di SceneConfig in cui inserire il riquadro, in ordine di
 * preferenza. La sezione ha cambiato nome tra le versioni:
 *
 *   v13 -> PARTS: tabs, basics, grid, lighting, ambience, footer
 *   v14 -> PARTS: tabs, basics, grid, levels, visibility, environment, misc, footer
 *
 * Si prova per id invece di controllare la versione del core: se un giorno la
 * sezione viene rinominata di nuovo, basta aggiungere una voce qui.
 */
const VISION_PART_IDS = ["visibility", "lighting"];

/**
 * Individua il contenitore della sezione vista/illuminazione.
 *
 * In v13 SceneConfig e' una ApplicationV2 e ogni PART (tabs, basics, grid,
 * lighting, ambience, footer) viene resa come elemento separato marcato con
 * `data-application-part`. Sono quelle le sezioni: nel DOM gli unici elementi
 * con `data-tab` sono gli <a class="item"> della nav, non i contenuti. Va quindi
 * usato l'id di parte, ed e' anche l'unico modo per ereditare in automatico lo
 * show/hide al cambio scheda.
 *
 * @param {HTMLElement} root
 * @returns {HTMLElement|null}
 */
function findVisionTab(app) {
  // Via principale: HandlebarsApplicationMixin espone le parti renderizzate come
  // mappa partId -> HTMLElement. Non dipende dagli attributi nel DOM.
  for (const id of VISION_PART_IDS) {
    const part = app?.parts?.[id];
    if (part instanceof HTMLElement) return part;
  }

  // Ripiego sull'attributo, per sottoclassi che non usano il mixin.
  const root = app?.element;
  if (!(root instanceof HTMLElement)) return null;
  for (const id of VISION_PART_IDS) {
    const el = root.querySelector(`[data-application-part="${id}"]`);
    if (el) return el;
  }
  return null;
}

/**
 * Costruisce il riquadro di configurazione.
 * @param {Scene} scene
 * @returns {HTMLFieldSetElement}
 */
function buildFieldset(scene) {
  const flags = scene.flags?.[MODULE_ID] ?? {};
  const units = scene.grid?.units || "";

  const fieldset = document.createElement("fieldset");
  fieldset.setAttribute(`data-${MODULE_ID}`, "");
  fieldset.innerHTML = `
    <legend>${game.i18n.localize("GLOBALVISION.Legend")}</legend>
    <div class="form-group">
      <label>${game.i18n.localize("GLOBALVISION.Enabled")}</label>
      <div class="form-fields">
        <input type="checkbox" name="flags.${MODULE_ID}.enabled" ${flags.enabled ? "checked" : ""}>
      </div>
      <p class="hint">${game.i18n.localize("GLOBALVISION.EnabledHint")}</p>
    </div>
    <div class="form-group">
      <label>${game.i18n.localize("GLOBALVISION.Range")}</label>
      <div class="form-fields">
        <input type="number" name="flags.${MODULE_ID}.range" min="0" step="any"
               value="${flags.range ?? 9}">
        <span class="units">${units}</span>
      </div>
      <p class="hint">${game.i18n.localize("GLOBALVISION.RangeHint")}</p>
    </div>
  `;
  return fieldset;
}

/**
 * Inserisce il riquadro nella parte Lighting.
 *
 * Usa `app.element` invece dell'elemento passato dall'hook: al momento della
 * chiamata quest'ultimo puo' non avere ancora le PART montate, ed e' la ragione
 * per cui il riquadro finiva fuori dalle schede.
 *
 * @param {Application} app
 * @returns {boolean} true se inserito (o gia' presente).
 */
function injectUI(app) {
  const root = app?.element;
  if (!(root instanceof HTMLElement)) return false;
  if (root.querySelector(`[data-${MODULE_ID}]`)) return true;

  const visionTab = findVisionTab(app);
  if (!visionTab) return false;

  visionTab.append(buildFieldset(app.document));
  app.setPosition?.({ height: "auto" });
  return true;
}

/** Tempo massimo di attesa della parte Lighting, in ms. */
const INJECT_TIMEOUT = 3000;

Hooks.on("renderSceneConfig", (app) => {
  if (injectUI(app)) return;

  const root = app?.element;
  if (!(root instanceof HTMLElement)) {
    console.error(
      `${MODULE_ID} | app.element non e' un HTMLElement:`,
      root,
      `(tipo: ${typeof root}, costruttore: ${root?.constructor?.name})`,
    );
    return;
  }

  // Il momento in cui le PART entrano nel DOM non e' garantito rispetto all'hook,
  // quindi invece di riprovare a intervalli fissi osservo l'albero e inserisco
  // appena la parte compare.
  const observer = new MutationObserver(() => {
    if (injectUI(app)) observer.disconnect();
  });
  observer.observe(root, { childList: true, subtree: true });

  setTimeout(() => {
    observer.disconnect();
    if (root.querySelector(`[data-${MODULE_ID}]`)) return;

    console.error(
      `${MODULE_ID} | Nessuna delle parti ${VISION_PART_IDS.join(", ")} e' comparsa entro ${INJECT_TIMEOUT}ms.`,
      "\napp.parts:",
      app.parts ? Object.keys(app.parts) : app.parts,
      "\nParti nel DOM:",
      Array.from(root.querySelectorAll("[data-application-part]")).map(
        (el) => el.dataset.applicationPart,
      ),
    );
  }, INJECT_TIMEOUT);
});
