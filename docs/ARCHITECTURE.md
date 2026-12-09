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

GET /api/content/audio/:characterId
  Response: { data: [...] }  // Dettagli audio con URL download

POST /api/content/register
  Body: { code }
  Response: { success: boolean, message, data }
```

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
4. **QR Scanner Modal** - Scanner webcam + input manuale
5. **Progress Overlay** - Progresso sincronizzazione in tempo reale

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

#### GET /user/characters
Ritorna i contenuti associati all'account utente.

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

I file `.MKI` sono MP3 offuscati con una trasformazione di byte dipendente dalla posizione:

```
chiave  = [0x30, 0x05, 0x19, 0x20]   indicizzata con (posizione % 4)
decodifica: mp3[i] = ROR3(mki[i] XOR chiave[i % 4])
codifica:  mki[i] = ROL3(mp3[i]) XOR chiave[i % 4]
```

dove ROR3/ROL3 ruota un byte di 3 bit. Lo schema è verificato byte a byte contro `wansors/myfaba-hacks` (`MKIDecipher.java`) e riprodotto da `MarcelloCuoghi/FabaForge` e `leouzz/fava`. L'endpoint `GET /api/audio/track` usa questa trasformazione per servire le tracce come MP3 riproducibili.

Il server myFaba fornisce anche `.mp3` diretti (URL pre-firmati S3) per preview nell'app.

#### GET /api/audio/track

Serve una traccia come MP3 riproducibile. Legge `CP<index>.MKI` dalla cartella `folder` sul dispositivo montato e la decodifica; se il file non c'è, scarica e decodifica l'URL firmato passato in `mki`.

Parametri: `folder` (es. `K0128`, solo lettere K e cifre), `index` (basato su 1), `mki` (opzionale, URL firmato di fallback).

### Naming Convention

- `K` + numero a 4 cifre = slot/cartella (es: `K0128`)
- `CP` + numero a 2 cifre + `.MKI` = traccia (es: `CP01.MKI`)
