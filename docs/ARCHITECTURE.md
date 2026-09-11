# Architettura OpenFaba

## Overview

OpenFaba è composta da due componenti principali:

1. **Backend Node.js** - Server Express che fa da proxy per le API myFaba e gestisce le operazioni sul filesystem
2. **Frontend Web** - Single-page app che gira nel browser

```
┌─────────────────┐     ┌─────────────────┐     ┌─────────────────┐
│     Browser     │────▶│  Node.js Server │────▶│  cms.myfaba.com │
│   (Frontend)    │◀────│    (Backend)    │◀────│     (API)       │
└─────────────────┘     └────────┬────────┘     └─────────────────┘
                                 │
                                 ▼
                        ┌─────────────────┐
                        │   FABA Device   │
                        │  (USB Storage)  │
                        └─────────────────┘
```

## Backend (server.js)

### Dipendenze

- `express` - Web server
- `amazon-cognito-identity-js` - Autenticazione AWS Cognito
- `node-fetch` - HTTP client (incluso in Node 18+)

### Endpoints

#### Autenticazione

```
POST /api/auth/login
  Body: { email, password }
  Response: { success: true, email }

POST /api/auth/logout
  Response: { success: true }

GET /api/auth/status
  Response: { authenticated: boolean }
```

#### Contenuti

```
GET /api/content/characters
  Response: { data: [...] }  // Lista contenuti utente

GET /api/content/all-characters
  Response: { count: number, data: [...] }  // Catalogo completo (~350 personaggi)

GET /api/content/audio/:characterId
  Response: { data: [...] }  // Dettagli audio con URL download

POST /api/content/register
  Body: { code }
  Response: { success: boolean, message, data }
```

`GET /api/content/all-characters` restituisce l'intero catalogo dei personaggi
disponibili sul server (proxy di `GET /characters`, ~350 voci), a differenza di
`/api/content/characters` che ritorna solo i contenuti posseduti dall'utente
(`/user/characters`). Dal catalogo è possibile inviare al dispositivo FABA solo
i personaggi posseduti (il campo `characterId` è sempre `null` per le voci non
possedute).

#### Sincronizzazione

```
GET /api/sync/stream?characterDir=K0128&tracks=[...]
  Response: Server-Sent Events stream
  Eventi: { step, message, detail, progress, total }

  Step values:
  - prepare: Preparazione cartella
  - download: Download dal server
  - write: Scrittura su FABA
  - complete: Completato
  - error: Errore
  - done: Fine stream

DELETE /api/sync/character/:folder
  Response: { success: boolean, deleted: number }
```

#### Device

```
GET /api/faba/status
  Response: { connected: boolean, mountPoint, contents: [...] }

POST /api/faba/eject
  Response: { success: boolean, message }
```

### Persistenza Credenziali

Le credenziali vengono salvate in `~/.faba-credentials.json`:

```json
{
  "email": "user@example.com",
  "tokens": {
    "idToken": "...",
    "accessToken": "...",
    "refreshToken": "..."
  }
}
```

## Frontend (public/index.html)

### Struttura

Single-file HTML con CSS e JavaScript inline per semplicità di deploy.

### Componenti UI

1. **Status Bar** - Mostra stato connessione FABA e autenticazione
2. **Login Card** - Form di login
3. **Content Grid** - Griglia contenuti con azioni sync/delete
4. **Catalog Card** - Catalogo completo dei personaggi dal server, con ricerca e invio al dispositivo
5. **QR Scanner Modal** - Scanner webcam + input manuale
6. **Progress Overlay** - Progresso sincronizzazione in tempo reale

### Catalogo Completo

La "Catalog Card" carica su richiesta (`loadCatalog`) l'intero catalogo tramite
`GET /api/content/all-characters` e lo mostra in griglia (`renderCatalog`) con un
campo di ricerca per titolo/codice. Il rendering è limitato ai primi 200
risultati per performance; la ricerca restringe l'elenco.

Ogni voce del catalogo ha un pulsante "Invia al dispositivo" / "Aggiorna"
(`syncCharacterFromCatalog`) che sincronizza le tracce sul FABA riusando lo
stream SSE (`streamSyncTracks`, condiviso con `syncCharacter`).

**Vincolo importante:** l'API `GET /user/audio` restituisce gli URL delle tracce
**solo per i contenuti posseduti** dall'utente e **ignora** i parametri
`characterId`/`characterDir` (ritorna sempre gli stessi contenuti posseduti).
Inoltre nel catalogo il campo `characterId` è sempre `null`. Di conseguenza
l'invio al dispositivo è possibile solo per i personaggi presenti in `audioMap`
(posseduti); per gli altri il pulsante è disabilitato ("Non disponibile") e il
contenuto va prima aggiunto all'account (es: tramite QR/codice).

### Librerie Esterne

- `html5-qrcode` (CDN) - Scanner QR code via webcam

### Flusso Sincronizzazione

```
1. Click "Sincronizza"
   │
2. Fetch /api/content/audio/:id
   │
3. Find matching characterDir
   │
4. Open SSE connection to /api/sync/stream
   │
5. Receive progress events:
   │  - prepare
   │  - download (per ogni traccia)
   │  - write (per ogni traccia)
   │  - complete
   │  - done
   │
6. Close SSE, refresh UI
```

## API myFaba (Reverse Engineered)

### Autenticazione

AWS Cognito User Pool in `eu-west-3`:

- User Pool ID: `eu-west-3_55n00IVB6`
- Client ID: `578g34gv9hski7agkj66ecrcup`

### Endpoints Principali

Base URL: `https://cms.myfaba.com/api/v1`

#### GET /characters

Ritorna il catalogo completo dei personaggi (~350). Ogni voce include `id`,
`title`, `characterDir`, `description`, `characterId` (**sempre `null`** nel
catalogo) e i campi immagine (`daCharacterImage`, `characterImage`, `gridImage`,
`heroImage`, `siteImage`).

**Nota immagini (indagine completata):** nel catalogo tutti i campi immagine
sono **vuoti** per tutte le ~347 voci. Le immagini reali esistono solo in
`/user/characters` (contenuti posseduti) e puntano a
`https://faba-cpp-prod-public-684b9538.s3.eu-west-3.amazonaws.com/playlists/<uuid>/main-image.png`.

Non è possibile recuperare le immagini del catalogo perché:

- Il bucket S3 è pubblico in lettura per singolo oggetto (URL con UUID → 200),
  ma il `<uuid>` del playlist non è ricavabile da `characterContentId`/`id` e il
  listing del bucket è negato (`ListBucket` → 403).
- Non esiste un endpoint di dettaglio per singolo personaggio: `/characters/{id}`,
  `/character/{id}`, `/playlists/{id}`, `/character-content`, `/api/v2/characters`,
  ecc. restituiscono tutti 404.
- Nessun query param popola le immagini: `?populate=*`, `?include=images`,
  `?fields=...`, `?detail=true`, `?lang=it` restituiscono sempre lo stesso
  payload senza immagini.
- I set catalogo e posseduti sono **disgiunti** (i `characterDir` non si
  sovrappongono), quindi le immagini dei contenuti posseduti non coprono il
  catalogo.

Di conseguenza il frontend mostra un placeholder SVG inline (`PLACEHOLDER_IMG`)
per le voci del catalogo (riusando l'immagine di un contenuto posseduto solo se
per caso combacia il `characterDir`), con un handler `onerror` che sostituisce
anche eventuali immagini rotte.

#### GET /user/characters

Ritorna i contenuti associati all'account utente (stesso schema di `/characters`).

#### GET /user/audio

Ritorna tutti gli audio con URL pre-firmati S3 per il download.

Struttura risposta:

```json
{
  "data": [
    {
      "characterDir": "K0128",
      "chapters": [
        {
          "audioUrl": "https://myfaba.s3.../.MKI?...",
          "audioUrlMP3": "https://myfaba.s3.../.mp3?...",
          "fileSize": 456724,
          "order": 1
        }
      ]
    }
  ]
}
```

#### POST /miniature/pair

Registra un nuovo contenuto tramite codice QR.

```json
// Request
{ "code": "ABC123XYZ" }

// Response (success)
{ "result": true, "message": "...", "data": {...} }

// Response (error)
{ "result": false, "message": "Miniature not found", "code": 404 }
```

## Formato File FABA

### Struttura Device

```
/Volumes/FABA-BOX/     (macOS)
D:\                    (Windows)
│
└── MKI01/
    ├── K0000/         # Slot 0 (default/vuoto)
    ├── K0001/         # Slot 1
    │   ├── CP01.MKI   # Traccia 1
    │   ├── CP02.MKI   # Traccia 2
    │   └── ...
    ├── K0128/         # Slot 128
    └── ...
```

### File .MKI

I file `.MKI` sono audio in formato proprietario, probabilmente:

- Codificati per un chip audio specifico del dispositivo
- Non decodificabili senza conoscere l'algoritmo

Il server myFaba fornisce sia i file `.MKI` (per il device) che `.mp3` (per preview nell'app).

### Naming Convention

- `K` + numero a 4 cifre = slot/cartella (es: `K0128`)
- `CP` + numero a 2 cifre + `.MKI` = traccia (es: `CP01.MKI`)
