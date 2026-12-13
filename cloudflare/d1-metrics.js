// Lightweight per-request D1 instrumentation using D1 result meta.rows_read / meta.rows_written.
// Wraps env.DB without changing query semantics, exposes summary headers on API responses,
// and logs high-read requests so expensive queries can be identified quickly.

const DEFAULT_HIGH_READ_THRESHOLD = 100;

function summarizeSql(sql) {
  return String(sql || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

export function createD1MetricsCollector({
  route = '',
  method = 'GET',
  highReadThreshold = DEFAULT_HIGH_READ_THRESHOLD
} = {}) {
  const entries = [];
  const totals = {
    queries: 0,
    rows_read: 0,
    rows_written: 0,
    duration_ms: 0,
    unmeasured_queries: 0
  };

  function record(sql, meta) {
    totals.queries += 1;
    if(meta?.rows_read===undefined)totals.unmeasured_queries+=1;
    const rowsRead = Number(meta?.rows_read || 0);
    const rowsWritten = Number(meta?.rows_written || 0);
    const duration = Number(meta?.duration || 0);
    totals.rows_read += rowsRead;
    totals.rows_written += rowsWritten;
    totals.duration_ms += duration;
    entries.push({
      sql: summarizeSql(sql),
      rows_read: rowsRead,
      rows_written: rowsWritten,
      duration_ms: duration
    });
  }

  return {
    route,
    method,
    highReadThreshold,
    record,
    snapshot() {
      const top = [...entries]
        .sort((a, b) => b.rows_read - a.rows_read)
        .slice(0, 3);
      return {
        route,
        method,
        ...totals,
        duration_ms: Math.round(totals.duration_ms * 100) / 100,
        top_queries: top
      };
    },
    attachHeaders(response) {
      if (!response || response.status === 101 || totals.queries === 0) return response;
      const headers = new Headers(response.headers);
      headers.set('X-D1-Queries', String(totals.queries));
      headers.set('X-D1-Rows-Read', String(totals.rows_read));
      headers.set('X-D1-Rows-Written', String(totals.rows_written));
      headers.set('X-D1-Unmeasured-Queries',String(totals.unmeasured_queries));
      const existingTiming = headers.get('Server-Timing');
      const d1Timing = `d1;dur=${(Math.round(totals.duration_ms * 100) / 100)};desc="q=${totals.queries},r=${totals.rows_read},w=${totals.rows_written}"`;
      headers.set('Server-Timing', existingTiming ? `${existingTiming}, ${d1Timing}` : d1Timing);
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers
      });
    },
    logIfExpensive(logger = console.warn) {
      if (totals.rows_read < highReadThreshold) return false;
      const snap = this.snapshot();
      try {
        logger(JSON.stringify({
          event: 'd1.high_rows_read',
          ...snap
        }));
      } catch {}
      return true;
    }
  };
}

const RAW_STMT = Symbol('d1-metrics-raw-stmt');
const SQL_TEXT = Symbol('d1-metrics-sql');

function wrapStatement(rawStmt, sql, collector, prepare, bindings=[]) {
  const wrapper = {
    [RAW_STMT]: rawStmt,
    [SQL_TEXT]: sql,
    bind(...params) {
      return wrapStatement(rawStmt.bind(...params), sql, collector, prepare, params);
    },
    async all() {
      const result = await rawStmt.all();
      collector.record(sql, result?.meta);
      return result;
    },
    async run() {
      const result = await rawStmt.run();
      collector.record(sql, result?.meta);
      return result;
    },
    async first(colName) {
      // Collect full D1 metadata only for a bounded SELECT. Never replace an
      // unbounded first() with all(): doing so can scan/transfer every match.
      if(colName===undefined&&/^\s*SELECT\b/i.test(sql)){
        const trimmed=sql.trim().replace(/;$/,'');
        let limited=null;
        if(/\bLIMIT\s+1\s*$/i.test(trimmed))limited=rawStmt;
        else if(!/\bLIMIT\b|;|--|\/\*/i.test(trimmed)){
          limited=prepare(trimmed+' LIMIT 1');
          if(bindings.length)limited=limited.bind(...bindings);
        }
        if(limited&&typeof limited.all==='function'){
          const result=await limited.all();
          collector.record(sql,result?.meta);
          return result?.results?.[0]??null;
        }
      }
      const row = colName === undefined ? await rawStmt.first() : await rawStmt.first(colName);
      collector.record(sql, row?.meta);
      return row;
    },
    async raw(options) {
      const rows = options === undefined ? await rawStmt.raw() : await rawStmt.raw(options);
      collector.record(sql, rows?.meta);
      return rows;
    }
  };
  return wrapper;
}

export const RAW_DB = Symbol('d1-raw-db');

export function instrumentD1(db, collector, rootDb = db?.[RAW_DB] || db) {
  if (!db || !collector) return db;
  return {
    [RAW_DB]: rootDb,
    prepare(sql) {
      return wrapStatement(db.prepare(sql), sql, collector, query=>db.prepare(query));
    },
    async batch(statements) {
      const list = Array.isArray(statements) ? statements : [];
      const rawList = list.map(item => (item && item[RAW_STMT] ? item[RAW_STMT] : item));
      const sqlList = list.map(item => (item && item[SQL_TEXT] ? item[SQL_TEXT] : 'batch'));
      const results = await db.batch(rawList);
      for (let i = 0; i < (results?.length || 0); i++) {
        collector.record(sqlList[i] || 'batch', results[i]?.meta);
      }
      return results;
    },
    async exec(sql) {
      const result = await db.exec(sql);
      collector.record(sql, result);
      return result;
    },
    ...(typeof db.withSession === 'function'
      ? {withSession(constraint) { return instrumentD1(db.withSession(constraint), collector, rootDb); }}
      : {})
  };
}
