import express from 'express';
import { CognitoUserPool, CognitoUser, AuthenticationDetails } from 'amazon-cognito-identity-js';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { existsSync, mkdirSync, createWriteStream, readdirSync, unlinkSync, statSync, readFileSync, writeFileSync } from 'fs';
import { readdir } from 'fs/promises';
import https from 'https';
import { homedir } from 'os';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json());
app.use(express.static(join(__dirname, 'public')));

// Cognito configuration (from myFaba app)
const COGNITO_CONFIG = {
  UserPoolId: 'eu-west-3_55n00IVB6',
  ClientId: '578g34gv9hski7agkj66ecrcup'
};

const API_BASE = 'https://cms.myfaba.com/api/v1';
const FABA_MOUNT = process.env.FABA_MOUNT || '/Volumes/FABA-BOX/MKI01';
const CREDENTIALS_FILE = join(homedir(), '.faba-credentials.json');

// Store tokens in memory
let currentTokens = null;

// Load saved credentials on startup
function loadSavedCredentials() {
  try {
    if (existsSync(CREDENTIALS_FILE)) {
      const data = JSON.parse(readFileSync(CREDENTIALS_FILE, 'utf8'));
      if (data.tokens) {
        currentTokens = data.tokens;
        console.log('Loaded saved credentials for:', data.email);
        return true;
      }
    }
  } catch (e) {
    console.error('Error loading credentials:', e.message);
  }
  return false;
}

// Save credentials to file
function saveCredentials(email, tokens) {
  try {
    writeFileSync(CREDENTIALS_FILE, JSON.stringify({ email, tokens }, null, 2));
    console.log('Credentials saved for:', email);
  } catch (e) {
    console.error('Error saving credentials:', e.message);
  }
}

// Clear saved credentials
function clearCredentials() {
  try {
    if (existsSync(CREDENTIALS_FILE)) {
      unlinkSync(CREDENTIALS_FILE);
    }
  } catch (e) {
    console.error('Error clearing credentials:', e.message);
  }
}

// Load credentials at startup
loadSavedCredentials();

// Initialize Cognito
const userPool = new CognitoUserPool(COGNITO_CONFIG);

// Helper to make authenticated API calls
async function fabaApiCall(endpoint, method = 'GET', body = null) {
  if (!currentTokens) {
    throw new Error('Not authenticated');
  }

  const options = {
    method,
    headers: {
      'Authorization': `Bearer ${currentTokens.idToken}`,
      'Content-Type': 'application/json'
    }
  };

  if (body) {
    options.body = JSON.stringify(body);
  }

  const response = await fetch(`${API_BASE}${endpoint}`, options);

  if (!response.ok) {
    throw new Error(`API error: ${response.status}`);
  }

  return response.json();
}

// Download file with progress
function downloadFile(url, destPath) {
  return new Promise((resolve, reject) => {
    const file = createWriteStream(destPath);

    https.get(url, (response) => {
      const totalSize = parseInt(response.headers['content-length'], 10);
      let downloadedSize = 0;

      response.on('data', (chunk) => {
        downloadedSize += chunk.length;
      });

      response.pipe(file);

      file.on('finish', () => {
        file.close();
        resolve({ size: downloadedSize });
      });

      file.on('error', (err) => {
        unlinkSync(destPath);
        reject(err);
      });
    }).on('error', (err) => {
      reject(err);
    });
  });
}

// API Routes

// Check if Faba is connected
app.get('/api/faba/status', (req, res) => {
  const connected = existsSync(FABA_MOUNT);
  let contents = [];

  if (connected) {
    try {
      contents = readdirSync(FABA_MOUNT)
        .filter(f => f.startsWith('K') && !f.startsWith('.'))
        .map(folder => {
          const folderPath = join(FABA_MOUNT, folder);
          if (!existsSync(folderPath) || !statSync(folderPath).isDirectory()) {
            return { folder, trackCount: 0 };
          }
          const files = readdirSync(folderPath).filter(f => f.endsWith('.MKI'));
          return { folder, trackCount: files.length };
        })
        .filter(f => f.trackCount > 0);
    } catch (e) {
      console.error('Error reading Faba:', e);
    }
  }

  res.json({ connected, mountPoint: FABA_MOUNT, contents });
});

// Login
app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body;

  const authDetails = new AuthenticationDetails({
    Username: email,
    Password: password
  });

  const cognitoUser = new CognitoUser({
    Username: email,
    Pool: userPool
  });

  cognitoUser.authenticateUser(authDetails, {
    onSuccess: (result) => {
      currentTokens = {
        idToken: result.getIdToken().getJwtToken(),
        accessToken: result.getAccessToken().getJwtToken(),
        refreshToken: result.getRefreshToken().getToken()
      };
      saveCredentials(email, currentTokens);
      res.json({ success: true, email });
    },
    onFailure: (err) => {
      console.error('Auth error:', err);
      res.status(401).json({ success: false, error: err.message });
    }
  });
});

// Logout
app.post('/api/auth/logout', (req, res) => {
  currentTokens = null;
  clearCredentials();
  res.json({ success: true });
});

// Check auth status
app.get('/api/auth/status', (req, res) => {
  res.json({ authenticated: !!currentTokens });
});

// Get user's characters/content
app.get('/api/content/characters', async (req, res) => {
  try {
    const data = await fabaApiCall('/user/characters');
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// MKI files are MP3s obfuscated with a position-dependent byte transform:
// mp3[i] = ROR3(mki[i] ^ KEY[i % 4]) with KEY = 30 05 19 20.
// Verified against wansors/myfaba-hacks (MKIDecipher.java), and reproduced by
// MarcelloCuoghi/FabaForge and leouzz/fava.
const MKI_KEY = [0x30, 0x05, 0x19, 0x20];

function decodeMki(buf) {
  const out = Buffer.alloc(buf.length);
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i] ^ MKI_KEY[i & 3];
    out[i] = ((b >> 3) | (b << 5)) & 0xFF;
  }
  return out;
}

// Get audio details for a character
app.get('/api/content/audio/:characterId', async (req, res) => {
  try {
    const data = await fabaApiCall(`/user/audio?characterId=${req.params.characterId}`);
    res.json(data);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Stream a track as playable MP3. Reads the .MKI from the device when the
// folder is synced, otherwise downloads the remote signed MKI URL and decodes it.
app.get('/api/audio/track', async (req, res) => {
  const { folder, mki } = req.query;
  const index = parseInt(req.query.index, 10);

  if (!/^K\d+$/i.test(folder || '') || !Number.isInteger(index) || index < 1) {
    return res.status(400).json({ error: 'Invalid folder or index' });
  }

  const filename = `CP${String(index).padStart(2, '0')}.MKI`;
  const devicePath = join(FABA_MOUNT, folder, filename);

  try {
    if (existsSync(devicePath)) {
      res.set('Content-Type', 'audio/mpeg');
      return res.send(decodeMki(readFileSync(devicePath)));
    }

    if (mki) {
      const response = await fetch(mki);
      if (!response.ok) throw new Error(`Download failed: ${response.status}`);
      res.set('Content-Type', 'audio/mpeg');
      return res.send(decodeMki(Buffer.from(await response.arrayBuffer())));
    }

    res.status(404).json({ error: 'Track not on device and no MKI URL given' });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Register new content via QR code
app.post('/api/content/register', async (req, res) => {
  try {
    const { code } = req.body;
    if (!code) {
      return res.status(400).json({ success: false, error: 'Codice mancante' });
    }

    const data = await fabaApiCall('/miniature/pair', 'POST', { code });

    if (data.result) {
      res.json({
        success: true,
        message: 'Contenuto registrato con successo!',
        data: data.data
      });
    } else {
      res.json({
        success: false,
        error: data.message || 'Codice non valido'
      });
    }
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// Sync a character to Faba (with SSE progress)
app.post('/api/sync/stream', async (req, res) => {
  const { characterDir, tracks } = req.body;

  // Setup SSE
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  const sendProgress = (step, message, detail = '', progress = 0, total = 0) => {
    res.write(`data: ${JSON.stringify({ step, message, detail, progress, total })}\n\n`);
  };

  try {
    if (!existsSync(FABA_MOUNT)) {
      sendProgress('error', 'FABA non collegato', 'Collega il dispositivo e riprova');
      res.end();
      return;
    }

    const targetDir = join(FABA_MOUNT, characterDir);
    const totalTracks = tracks.filter(t => t.audioUrl).length;

    // Step 1: Prepare folder
    sendProgress('prepare', 'Preparazione cartella', `Cartella: ${characterDir}`, 0, totalTracks);

    if (!existsSync(targetDir)) {
      mkdirSync(targetDir, { recursive: true });
    }

    // Clear existing files
    try {
      const existing = readdirSync(targetDir);
      const mkiFiles = existing.filter(f => f.endsWith('.MKI'));
      if (mkiFiles.length > 0) {
        sendProgress('prepare', 'Pulizia cartella', `Rimozione ${mkiFiles.length} file esistenti`, 0, totalTracks);
        for (const file of mkiFiles) {
          unlinkSync(join(targetDir, file));
        }
      }
    } catch (e) {
      console.error('Error clearing folder:', e);
    }

    // Step 2: Download and write each track
    const results = [];
    let trackNum = 0;

    for (let i = 0; i < tracks.length; i++) {
      const track = tracks[i];
      if (!track.audioUrl) continue;

      trackNum++;
      const filename = `CP${String(i + 1).padStart(2, '0')}.MKI`;
      const destPath = join(targetDir, filename);
      const fileSize = track.fileSize ? `(${(track.fileSize / 1024).toFixed(0)} KB)` : '';

      // Download phase
      sendProgress('download', `Download dal server`, `Traccia ${trackNum}/${totalTracks}: ${filename} ${fileSize}`, trackNum, totalTracks);

      try {
        await downloadFile(track.audioUrl, destPath);

        // Write phase (file is already written, but we signal completion)
        sendProgress('write', `Scrittura su FABA`, `Traccia ${trackNum}/${totalTracks}: ${filename} salvata`, trackNum, totalTracks);

        results.push({ filename, success: true });
      } catch (e) {
        sendProgress('error', `Errore traccia ${trackNum}`, e.message, trackNum, totalTracks);
        results.push({ filename, success: false, error: e.message });
      }
    }

    // Step 3: Complete
    const successCount = results.filter(r => r.success).length;
    const failCount = results.filter(r => !r.success).length;

    if (failCount === 0) {
      sendProgress('complete', 'Sincronizzazione completata!', `${successCount} tracce sincronizzate su FABA`, totalTracks, totalTracks);
    } else {
      sendProgress('complete', 'Sincronizzazione completata con errori', `${successCount} OK, ${failCount} fallite`, totalTracks, totalTracks);
    }

    sendProgress('done', 'done', JSON.stringify({ success: true, results }), totalTracks, totalTracks);

  } catch (e) {
    sendProgress('error', 'Errore', e.message);
  }

  res.end();
});

// Legacy sync endpoint (kept for compatibility)
app.post('/api/sync/character', async (req, res) => {
  const { characterId, characterDir, tracks } = req.body;

  if (!existsSync(FABA_MOUNT)) {
    return res.status(400).json({ error: 'Faba not connected' });
  }

  const targetDir = join(FABA_MOUNT, characterDir);

  if (!existsSync(targetDir)) {
    mkdirSync(targetDir, { recursive: true });
  }

  try {
    const existing = readdirSync(targetDir);
    for (const file of existing) {
      if (file.endsWith('.MKI')) {
        unlinkSync(join(targetDir, file));
      }
    }
  } catch (e) {
    console.error('Error clearing folder:', e);
  }

  const results = [];
  for (let i = 0; i < tracks.length; i++) {
    const track = tracks[i];
    if (!track.audioUrl) continue;

    const filename = `CP${String(i + 1).padStart(2, '0')}.MKI`;
    const destPath = join(targetDir, filename);

    try {
      await downloadFile(track.audioUrl, destPath);
      results.push({ filename, success: true });
    } catch (e) {
      results.push({ filename, success: false, error: e.message });
    }
  }

  res.json({ success: true, characterDir, results });
});

// Delete content from Faba
app.delete('/api/sync/character/:folder', (req, res) => {
  const { folder } = req.params;
  const targetDir = join(FABA_MOUNT, folder);

  if (!existsSync(targetDir)) {
    return res.status(404).json({ error: 'Folder not found' });
  }

  try {
    const files = readdirSync(targetDir);
    for (const file of files) {
      unlinkSync(join(targetDir, file));
    }
    res.json({ success: true, deleted: files.length });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Eject Faba (Mac only)
app.post('/api/faba/eject', (req, res) => {
  const { exec } = require('child_process');

  exec(`diskutil unmount "/Volumes/FABA-BOX"`, (error, stdout, stderr) => {
    if (error) {
      res.status(500).json({ error: error.message });
    } else {
      res.json({ success: true, message: stdout });
    }
  });
});

const PORT = process.env.PORT || 3333;
app.listen(PORT, () => {
  console.log(`
  ╔═══════════════════════════════════════╗
  ║         FABA Sync - Web App           ║
  ╠═══════════════════════════════════════╣
  ║  Open: http://localhost:${PORT}          ║
  ╚═══════════════════════════════════════╝
  `);
});
