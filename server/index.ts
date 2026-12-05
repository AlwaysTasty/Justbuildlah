import 'dotenv/config';
import path from 'node:path';
import express from 'express';
import { GoogleGenAI } from '@google/genai';
import { requireAuth, type AuthenticatedRequest } from './auth.js';
import { getGeminiApiKey, loadModelConfig } from './env.js';
import { createTasksRouter } from './tasks.js';

const models = loadModelConfig();
const port = Number(process.env.PORT || 8080);

const app = express();
app.use(express.json({ limit: '1mb' }));

// Every /api/* route requires a valid Firebase ID token.
app.use('/api', requireAuth);

app.get('/api/health', (req: AuthenticatedRequest, res) => {
  res.json({
    ok: true,
    uid: req.uid,
    models,
  });
});

app.post('/api/ping', async (_req: AuthenticatedRequest, res) => {
  try {
    const ai = new GoogleGenAI({ apiKey: getGeminiApiKey() });
    const response = await ai.models.generateContent({
      model: models.worker,
      contents: 'Reply OK',
    });
    res.json({ text: response.text ?? '' });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Gemini request failed';
    res.status(500).json({ error: message });
  }
});

app.use('/api', createTasksRouter(models));

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

const clientDist = path.resolve(process.cwd(), 'dist/client');
app.use(express.static(clientDist));

app.get('*', (_req, res) => {
  res.sendFile(path.join(clientDist, 'index.html'));
});

const server = app.listen(port, () => {
  console.log(`Brief server listening on port ${port}`);
});

// Safety net for long-running requests (BLUEPRINT §7).
server.requestTimeout = 0;
