# Global Vision

Modulo per Foundry VTT v13 che impone un **raggio visivo massimo** a tutti i token di una
scena - giocatori, PNG alleati e nemici - senza toccare i prototype token.

Replica il comportamento "vision limitation" di Perfect Vision: entri nella scena, apri la
scheda **Lighting** e imposti il cap. Un token con scurovisione 18 m in una scena con cap
9 m vedra 9 m; un token che gia vedeva 6 m resta a 6 m. Il limite e un tetto, non una
sostituzione.

## Installazione

Copiare la cartella in `Data/modules/global-vision` all'interno della user data di Foundry,
poi attivare il modulo nel mondo.

## Uso

Configurazione scena -> tab **Lighting** (v13) / **Visibility** (v14) -> riquadro
*Global Vision*:

- **Limita la vista** - attiva il cap sulla scena.
- **Raggio visivo massimo** - la distanza, nelle unita della griglia della scena.

Il cap e salvato come flag di scena (`flags.global-vision`), quindi e per-scena e viaggia
con l'esportazione della scena.

## Cosa viene limitato

| Elemento | Limitato |
|---|---|
| `sight.range` del token | si |
| Scurovisione (`basicSight`) | si |
| Percezione della luce (`lightPerception`) | si - niente e visibile oltre il cap, nemmeno se illuminato |
| Detection mode aggiuntive (tremorsense, ecc.) | si |
| Raggio delle luci (torce, AmbientLight) | no - le luci illuminano normalmente |

## Note tecniche

Il cap viene applicato in due punti, entrambi necessari:

1. `TokenDocument#prepareDerivedData` - limita `sight.range` e il `range` di ogni detection
   mode. Governa se un token **vede un altro token**.
2. `PointVisionSource#_getPolygonConfiguration` - limita il raggio del poligono di
   line-of-sight. Governa quanta **mappa** viene rivelata. Senza questo passaggio un'area
   illuminata oltre il cap resterebbe visibile pur non mostrando i token al suo interno.

Le detection mode con `range: null` (illimitato, il default di `lightPerception`) assumono
il valore del cap.

I prototype token non vengono mai modificati: `PrototypeToken` non e un `TokenDocument` e
non ha una scena come parent, quindi non entra mai nel clamp.

`lib-wrapper` e supportato ma non richiesto: se presente viene usato per convivere meglio
con altri moduli che intervengono sulla vista, altrimenti si applica una patch diretta sul
prototype.
