'use strict';

require('dotenv').config();
const express = require('express');
const fetch   = require('node-fetch');
const https   = require('https');
const path    = require('path');

const app = express();

// ── Config from .env ──────────────────────────────────────────
const N8N_HOST  = (process.env.N8N_HOST  || '').replace(/\/$/, '');
const API_KEY   = process.env.N8N_API_KEY  || '';
const TABLE_ID  = process.env.N8N_TABLE_ID || '';
const PORT      = parseInt(process.env.PORT || '3000', 10);
const SKIP_TLS  = process.env.N8N_SKIP_TLS_VERIFY === 'true';

const httpsAgent = new https.Agent({ rejectUnauthorized: !SKIP_TLS });

if (!N8N_HOST || !API_KEY || !TABLE_ID) {
  console.error('ERRO: Variáveis obrigatórias faltando no .env');
  if (!N8N_HOST)  console.error('  ✗ N8N_HOST');
  if (!API_KEY)   console.error('  ✗ N8N_API_KEY');
  if (!TABLE_ID)  console.error('  ✗ N8N_TABLE_ID');
  process.exit(1);
}

console.log('─────────────────────────────────────────────────────');
console.log('  Ingá Import · SMS Report Server');
console.log('  N8N_HOST :', N8N_HOST);
console.log('  TABLE_ID :', TABLE_ID);
console.log('  PORT     :', PORT);
console.log('─────────────────────────────────────────────────────');

app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => res.json({ status: 'ok', time: new Date().toISOString() }));

// ── Shared fetch helper ───────────────────────────────────────
async function n8nFetch(url) {
  const opts = {
    headers: { 'X-N8N-API-KEY': API_KEY, 'Accept': 'application/json' },
  };
  if (url.startsWith('https://')) opts.agent = httpsAgent;
  const r    = await fetch(url, opts);
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, ok: r.ok, text, json };
}

// ── Debug endpoint: http://localhost:8000/api/debug ───────────
app.get('/api/debug', async (_req, res) => {
  const results = {};
  // Note: NO ?limit param — n8n doesn't support it
  const endpoints = [
    `/api/v1/data-tables`,
    `/api/v1/data-tables/${TABLE_ID}`,
    `/api/v1/data-tables/${TABLE_ID}/rows`,
  ];
  for (const ep of endpoints) {
    const url = N8N_HOST + ep;
    try {
      const { status, ok, json, text } = await n8nFetch(url);
      results[ep] = { status, ok, body: json ?? text.slice(0, 800) };
    } catch (e) {
      results[ep] = { error: e.message, code: e.code };
    }
  }
  res.json({ config: { n8n_host: N8N_HOST, table_id: TABLE_ID }, results });
});

// ── Main data endpoint ────────────────────────────────────────
app.get('/api/data', async (_req, res) => {
  // Try the two most common n8n data table response formats
  // NO ?limit parameter — n8n returns 400 "Unknown query parameter 'limit'"
  const candidates = [
    `${N8N_HOST}/api/v1/data-tables/${TABLE_ID}`,
    `${N8N_HOST}/api/v1/data-tables/${TABLE_ID}/rows`,
  ];

  let lastError  = null;
  let lastStatus = null;

  for (const url of candidates) {
    console.log(`[${new Date().toISOString()}] Trying: ${url}`);
    try {
      const { status, ok, json, text } = await n8nFetch(url);
      lastStatus = status;
      console.log(`  → HTTP ${status}`);
      console.log(`  → Body: ${text.slice(0, 500)}`);

      if (!ok) {
        const msgs = {
          400: `Parâmetro inválido: ${text.slice(0, 200)}`,
          401: 'API Key inválida — verifique N8N_API_KEY no .env',
          403: 'Sem permissão — verifique permissões da API Key no n8n',
          404: 'Endpoint não encontrado — verifique N8N_TABLE_ID no .env',
        };
        lastError = msgs[status] || `n8n retornou HTTP ${status}: ${text.slice(0, 200)}`;
        continue;
      }

      if (!json) { lastError = 'Resposta não é JSON'; continue; }

      const rows = extractRows(json).map(normaliseRow);
      console.log(`  ✓ ${rows.length} registros`);
      return res.json({ rows, count: rows.length, fetchedAt: new Date().toISOString() });

    } catch (e) {
      console.error(`  ✗ ${e.message} | code: ${e.code}`);
      lastError = `${e.message}${e.code ? ' ('+e.code+')' : ''}`;
    }
  }

  return res.status(502).json({
    error: lastError || 'Não foi possível conectar ao n8n',
    hint:  'Abra http://localhost:8000/api/debug para diagnóstico',
    lastHttpStatus: lastStatus,
  });
});

// ── Helpers ───────────────────────────────────────────────────
function extractRows(json) {
  if (Array.isArray(json))         return json;
  if (Array.isArray(json.rows))    return json.rows;
  if (Array.isArray(json.data))    return json.data;
  if (Array.isArray(json.items))   return json.items;
  if (Array.isArray(json.results)) return json.results;
  for (const val of Object.values(json)) {
    if (Array.isArray(val)) return val;
  }
  return [];
}

function normaliseRow(r) {
  return {
    id:             r.id             ?? r.ID             ?? null,
    numeroTelefone: r.numeroTelefone ?? r.numero_telefone ?? r.phone ?? r.telefone ?? '',
    status:         r.status         ?? '',
    motivoErro:     r.motivoErro     ?? r.motivo_erro    ?? r.errorReason ?? r.error_reason ?? null,
    createdAt:      r.createdAt      ?? r.created_at     ?? '',
    updatedAt:      r.updatedAt      ?? r.updated_at     ?? '',
  };
}

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`  ✓ Servidor em http://localhost:${PORT}`);
  console.log(`  ✓ Debug em   http://localhost:${PORT}/api/debug`);
  console.log('─────────────────────────────────────────────────────');
});