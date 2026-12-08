# Régie XR

Régie locale et hors ligne pour piloter une flotte de casques Meta Quest 2 et Quest 3 pendant un événement : état en direct, lancement et arrêt des expériences, installation d'APK, envoi de médias, groupes et journal, depuis un seul tableau de bord web.

Tout passe par **ADB en Wi-Fi** : aucune app n'est à installer sur les casques pour cette première version, et aucun accès Internet n'est nécessaire pendant l'exploitation.

## Ce que fait cette version (MVP)

- **Tableau de bord temps réel** : une tuile par casque avec batterie et charge, température, signal Wi-Fi (dBm), app au premier plan, casque porté ou posé, modèle, groupes. Relevé toutes les 5 s (réglable).
- **Alertes** : hors ligne, batterie faible, surchauffe, Wi-Fi faible, échec de transfert. Seuils réglables.
- **Commandes** sur un casque, une sélection, un groupe ou toute la flotte : lancer une app, l'arrêter, volume +/−/muet, garder éveillé, redémarrer.
- **Pseudo-kiosque** : « Verrouiller » relance automatiquement l'app choisie si le spectateur la quitte.
- **Groupes** (Salle A, Salle B, VF/VO…) : un casque peut appartenir à plusieurs groupes.
- **Bibliothèque** : déposez des APK (installés sur les casques) et des médias (copiés dans `/sdcard/Movies/Regie`), 5 transferts en parallèle, progression par casque.
- **Journal** de toutes les actions et des pertes de connexion, exportable en CSV.
- **Mode simulation** : 25 casques virtuels pour se former ou tester sans matériel.

## Installation du PC de régie

1. Installez **Node.js 22 LTS** : <https://nodejs.org>.
2. Installez les **Android platform-tools** (contient `adb`) : <https://developer.android.com/tools/releases/platform-tools>. Ajoutez le dossier au `PATH`, ou indiquez son chemin avec la variable `ADB_PATH`.
3. Dans ce dossier :

```bash
npm install
npm start          # régie réelle, sur http://localhost:8080
npm run sim        # simulation de 25 casques, sans matériel
```

Le terminal affiche aussi l'adresse à ouvrir depuis une tablette ou un téléphone du même réseau.

Sous Windows, si `adb` n'est pas dans le PATH :

```powershell
$env:ADB_PATH="C:\platform-tools\adb.exe"; npm start
```

Variables utiles : `PORT` (8080 par défaut), `ADB_PATH`, `REGIE_DATA` (dossier des données, `./data` par défaut).

## Préparer chaque casque (une fois, avant l'événement)

1. Créez une organisation développeur Meta (gratuite) et activez le **mode développeur** du casque depuis l'app Meta Horizon sur téléphone.
2. Connectez le casque au **Wi-Fi de la régie**. Dans le routeur, réservez-lui une adresse fixe (ex. Casque 07 → 192.168.50.107).
3. Branchez-le en USB au PC de régie et acceptez « Autoriser le débogage USB » (cochez « Toujours autoriser »).
4. Dans la régie, onglet **Installation** → « Chercher les casques USB » → donnez-lui son nom → **Activer le Wi-Fi et enregistrer**. Débranchez : il apparaît en ligne.
5. Collez une étiquette avec le même nom sur le casque.

Vous pouvez aussi ajouter un casque directement par son adresse IP s'il a déjà ADB Wi-Fi actif.

### Limite connue : redémarrage

Sur Quest, ADB Wi-Fi est en général désactivé après un **redémarrage** du casque. Le casque passe alors « hors ligne » dans la régie : rebranchez-le quelques secondes en USB et refaites l'étape 4. La V2 (app agent sur le casque) supprimera cette contrainte. Évitez donc d'éteindre complètement les casques : préférez la veille.

## Réseau conseillé

- Routeur Wi-Fi 6/6E dédié, sans Internet, un seul SSID pour les casques.
- Canal 5 GHz fixe hors DFS (36 à 48), ou 6 GHz pour les Quest 3 (le Quest 2 ne capte pas le 6 GHz).
- PC de régie relié **en Ethernet** au routeur.
- Gros médias chargés la veille : 5 Go × 25 casques ≈ 125 Go, soit de l'ordre d'une heure en Wi-Fi.

## Apps du Meta Horizon Store

La régie lance et arrête les apps du Store comme les autres, mais ne peut pas les installer : installez-les depuis le Store, en ligne, avec un compte Meta qui les possède. **Lancez chacune une fois casque hors ligne** sur le routeur de l'événement pour vérifier qu'elle démarre sans Internet (certaines vérifient leur licence en ligne).

Donnez un nom lisible à chaque paquet Android dans **Installation → Nommer les applications**.

## Points à valider sur un vrai casque

- **Casque porté / posé** : la lecture du capteur de proximité via `dumpsys vrpowermanager` varie selon la version du système. Si la tuile affiche « 👤 ? », l'information n'est pas disponible par ADB et viendra de l'agent en V2.
- **Garder éveillé** utilise la commande `com.oculus.vrpowermanager.prox_close`, connue mais non documentée par Meta ; elle se réinitialise au redémarrage.

## Données

Tout est stocké dans `data/` : `config.json` (casques, groupes, noms d'apps, réglages, modifiable à la main serveur arrêté), `journal.jsonl` et `library/` (fichiers déposés).

## Développement

```bash
npm test          # tests du serveur (parseurs ADB, flotte, API, faux adb)
npm run typecheck
npm run dev       # serveur en simulation avec rechargement
npm run dev:web   # interface sur http://localhost:5173 (proxy vers le serveur)
```

Structure : `server/` (Node.js + TypeScript, Fastify, WebSocket), `web/` (React + Vite).

## Feuille de route

- **V2** : app agent Android sur les casques (reconnexion seule, télémétrie fine), lecteur 360°/180° synchronisé (Play, Pause, Seek, timecode par casque, recentrage, volume max, salle d'attente), playlists, audio de salle synchronisé, aperçu écran via scrcpy.
- **Plus tard** : vrai kiosque et démarrage au boot via Meta Horizon Managed Services, streaming live, DRM, licences.
