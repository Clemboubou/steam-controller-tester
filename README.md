# Testeur Steam Controller (2026)

Une page locale pour tester la nouvelle **Steam Controller de Valve (2026)** : boutons, sticks, drift, pavés tactiles, gyroscope et vibration.

![Aperçu](docs/apercu.png)

*Aperçu en mode démo (`?demo`), avec des données simulées.*

## Pourquoi un petit serveur local ?

La Steam Controller n'est pas une manette classique : l'API Gamepad du navigateur ne voit ni les pavés tactiles, ni les capteurs de toucher, ni les boutons arrière, ni le gyroscope. WebHID pourrait la lire, mais seulement dans Chrome ou Edge.

Ici, un petit programme Node (`server.mjs`) lit la manette en HID brut avec [node-hid](https://github.com/node-hid/node-hid), puis relaie les données à la page par WebSocket. **La page fonctionne dans n'importe quel navigateur, Firefox compris.**

## Ce qu'on peut tester

| Onglet | Contenu |
| --- | --- |
| Boutons et sticks | Tous les boutons sur un schéma de la manette, dont L4, L5, R4 et R5, le toucher des sticks et des poignées, et les gâchettes analogiques |
| Drift du stick | Écart au repos, mesuré seulement quand le pouce ne touche pas le stick, avec un zoom ×5 |
| Pavés tactiles | Position, trace, pression et clic |
| Gyroscope | Manette en 3D qui suit les mouvements, vitesses en °/s |
| Vibration | Les deux moteurs, et des tics, clics, impulsions et sons sur chaque pavé |
| Données brutes | Interfaces HID, cadence, boutons actifs et octets reçus |

## Installation

Il faut [Node.js](https://nodejs.org) 18 ou plus récent.

```
git clone https://github.com/Clemboubou/steam-controller-tester.git
cd steam-controller-tester
npm install --omit=dev
npm start
```

Sous Windows, vous pouvez aussi double-cliquer sur `Lancer.bat`. La page s'ouvre sur http://127.0.0.1:8765.

Ensuite, allumez la manette avec le bouton Steam.

## Matériel pris en charge

| Branchement | VID:PID | État |
| --- | --- | --- |
| Puck (dongle sans fil) | `28DE:1304` | Testé sous Windows 11 |
| Câble USB-C | `28DE:1302` | Pris en charge, pas encore testé |
| Dongle Nereid | `28DE:1305` | Pris en charge, pas encore testé |

La Steam Controller de 2015 n'est pas prise en charge.

Steam peut rester ouvert : la lecture fonctionne en parallèle.

## Fonctionnement

Le protocole vient du pilote officiel de Valve dans SDL ([`SDL_hidapi_steam_triton.c`](https://github.com/libsdl-org/SDL/blob/main/src/joystick/hidapi/SDL_hidapi_steam_triton.c) et [`controller_structs.h`](https://github.com/libsdl-org/SDL/blob/main/src/joystick/hidapi/steam/controller_structs.h)).

- **Lizard mode :** toutes les 2 secondes, le serveur envoie le rapport de fonctionnalité `0x87`. Il coupe l'émulation clavier et souris, et active le gyroscope. Quand le serveur s'arrête, la manette repasse d'elle-même en lizard mode.
- **État de la manette :** les rapports `0x42`, `0x45` et `0x47` font environ 260 par seconde. Ils contiennent les boutons sur 32 bits, les gâchettes, les sticks, les pavés avec la pression, l'accéléromètre et le gyroscope.
- **Batterie :** rapport `0x43`.
- **Vibration :** rapport de sortie `0x80`, renvoyé toutes les 40 ms, car la manette coupe d'elle-même au bout d'environ 50 ms.
- **Haptique des pavés :** rapports de sortie `0x81` à `0x83`.

Le serveur n'écoute que sur `127.0.0.1` et refuse les connexions WebSocket venant d'autres sites.

## Crédits

- Dessin de la manette : [sc-controller-cc](https://github.com/Patola/sc-controller-cc) (`images/controller-images/sc2.svg`, GPL-2.0), couleurs adaptées.
- Icônes : [Lucide](https://lucide.dev) (licence ISC).
- Protocole : [SDL](https://github.com/libsdl-org/SDL) (licence zlib).

## Licence

GPL-2.0, à cause du dessin repris de sc-controller. Voir [LICENSE](LICENSE).

Ce projet n'est ni affilié à Valve, ni approuvé par Valve. « Steam » et « Steam Controller » sont des marques de Valve Corporation.
