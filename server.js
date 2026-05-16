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

// ── Fetch helper ──────────────────────────────────────────────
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

// ── Fetch ALL rows following cursor pagination ─────────────────
// n8n returns { data: [...], nextCursor: "base64string" }
// We keep fetching until nextCursor is null/missing
async function fetchAllRows() {
  const baseUrl = `${N8N_HOST}/api/v1/data-tables/${TABLE_ID}/rows`;
  let allRows   = [];
  let cursor    = null;
  let page      = 1;

  do {
    const url = cursor
      ? `${baseUrl}?cursor=${encodeURIComponent(cursor)}`
      : baseUrl;

    console.log(`  Page ${page}: ${url}`);

    const { status, ok, json, text } = await n8nFetch(url);

    if (!ok) {
      const msgs = {
        401: 'API Key inválida — verifique N8N_API_KEY no .env',
        403: 'Sem permissão — verifique permissões da API Key no n8n',
        404: 'Endpoint não encontrado — verifique N8N_TABLE_ID no .env',
      };
      throw new Error(msgs[status] || `n8n retornou HTTP ${status}: ${text.slice(0, 200)}`);
    }

    if (!json) throw new Error('Resposta não é JSON válido');

    // Response shape: { data: [...rows...], nextCursor: "..." | null }
    const rows = Array.isArray(json.data) ? json.data : [];
    allRows = allRows.concat(rows);

    cursor = json.nextCursor || null;
    page++;

    console.log(`  → ${rows.length} rows (total so far: ${allRows.length}), nextCursor: ${cursor ? 'yes' : 'none'}`);

  } while (cursor);

  return allRows;
}

// ── Main data endpoint ────────────────────────────────────────
app.get('/api/data', async (_req, res) => {
  console.log(`[${new Date().toISOString()}] GET /api/data — fetching all rows from n8n`);

  try {
    const rows = await fetchAllRows();
    const normalised = rows.map(normaliseRow);
    console.log(`  ✓ Total: ${normalised.length} registros`);
    return res.json({ rows: normalised, count: normalised.length, fetchedAt: new Date().toISOString() });

  } catch (e) {
    console.error(`  ✗ ${e.message}`);
    return res.status(502).json({
      error:  e.message,
      detail: 'Verifique as variáveis no .env e os logs do servidor',
    });
  }
});

// ── Debug endpoint: http://localhost:8000/api/debug ───────────
app.get('/api/debug', async (_req, res) => {
  const url = `${N8N_HOST}/api/v1/data-tables/${TABLE_ID}/rows`;
  try {
    const { status, ok, json, text } = await n8nFetch(url);
    res.json({
      config: { n8n_host: N8N_HOST, table_id: TABLE_ID },
      endpoint: url,
      status,
      ok,
      body: json ?? text.slice(0, 1000),
    });
  } catch (e) {
    res.json({ error: e.message, code: e.code });
  }
});

// ── Row normaliser ────────────────────────────────────────────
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