# OpenFaba

Un'alternativa open source all'app ufficiale myFaba Desktop per gestire il tuo dispositivo FABA.

<img width="1710" height="989" alt="image" src="https://github.com/user-attachments/assets/68ba7710-83b9-42cf-946e-8b7578b3cf45" />

## Caratteristiche

- **Sincronizzazione contenuti**: Scarica e sincronizza i contenuti acquistati sul tuo FABA
- **Catalogo completo**: Sfoglia tutti i personaggi disponibili sul server myFaba, con ricerca, e inviali al dispositivo
- **Scanner QR Code**: Aggiungi nuovi contenuti scansionando il QR code o inserendo il codice manualmente
- **Progresso in tempo reale**: Visualizza lo stato del download e della scrittura su dispositivo
- **Persistenza credenziali**: Le credenziali vengono salvate localmente per non doverle reinserire

## Requisiti

- Node.js 18+
- Un account myFaba con contenuti acquistati
- Dispositivo FABA collegato via USB

## Installazione

```bash
git clone https://github.com/gabro/openfaba.git
cd openfaba
npm install
npm start
```

Poi apri <http://localhost:3333> nel browser.

## Architettura

```
openfaba/
├── server.js          # Backend Express con API proxy e gestione file
├── public/
│   └── index.html     # Frontend single-page app
├── package.json
└── docs/
    └── ARCHITECTURE.md
```

### Backend (server.js)

Il backend Node.js/Express gestisce:

- **Autenticazione**: Proxy verso AWS Cognito per il login
- **API Proxy**: Inoltra le richieste alle API di myfaba.com
- **Gestione file**: Scarica i file .MKI e li scrive sul dispositivo FABA
- **SSE (Server-Sent Events)**: Streaming del progresso di sincronizzazione

### Frontend (public/index.html)

Single-page app vanilla JS che offre:

- Login con credenziali myFaba
- Visualizzazione contenuti acquistati
- Sincronizzazione con progress bar in tempo reale
- Catalogo completo dei personaggi con ricerca e invio al dispositivo
- Scanner QR code per aggiungere nuovi contenuti

## API myFaba

L'app utilizza le seguenti API di `cms.myfaba.com`:

| Endpoint | Descrizione |
| ---------- | ------------- |
| `GET /api/v1/user/characters` | Lista contenuti dell'utente |
| `GET /api/v1/characters` | Catalogo completo dei personaggi (~350) |
| `GET /api/v1/user/audio` | Dettagli audio e URL download |
| `POST /api/v1/miniature/pair` | Registra nuovo contenuto via codice QR |

### Autenticazione

L'autenticazione avviene tramite AWS Cognito:

- User Pool: `eu-west-3_55n00IVB6`
- Region: `eu-west-3`

## Formato file FABA

Il dispositivo FABA si monta come storage USB (`/Volumes/FABA-BOX` su macOS).

Struttura:

```
FABA-BOX/
└── MKI01/
    ├── K0000/          # Slot contenuto
    │   ├── CP01.MKI    # Traccia 1
    │   ├── CP02.MKI    # Traccia 2
    │   └── ...
    ├── K0001/
    └── ...
```

I file `.MKI` sono in formato proprietario (audio codificato per il chip del dispositivo).

## Licenza

MIT

## Disclaimer

Questo progetto non è affiliato con FABA S.r.l. È un progetto indipendente creato per uso personale.
