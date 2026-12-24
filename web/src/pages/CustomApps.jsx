import React, { useMemo, useState } from 'react';
import { FileCode2, Puzzle, Upload, Link2, ClipboardPaste, ExternalLink, RefreshCw } from 'lucide-react';
import { api, useApp, useLoad, AppIcon, Modal, useToast, ago } from '../lib.jsx';

const METHOD_TONE = { get: 'ok', post: 'info', put: 'warn', patch: 'warn', delete: 'err', head: 'plain', options: 'plain' };

// Lives under Connections: apps your workflows can use beyond the built-in ones.
export default function CustomApps({ onConnect }) {
  const { ws, user, reloadConnectors, connectorById } = useApp();
  const toast = useToast();
  const { data, reload } = useLoad(() => api.get(`/custom-connectors?workspaceId=${ws.id}`), [ws.id]);
  const [modal, setModal] = useState(null);
  const canEdit = ['owner', 'admin', 'editor'].includes(ws.role);
  const done = async (msg) => { setModal(null); await Promise.all([reload(), reloadConnectors()]); if (msg) toast(msg); };
  const toggle = async (a) => { try { await api.patch(`/custom-connectors/${a.id}`, { enabled: !a.enabled }); done(a.enabled ? `${a.name} turned off` : `${a.name} turned on`); } catch (e) { toast(e.message, 'error'); } };
  const remove = async (a) => {
    if (!window.confirm(`Remove ${a.name}? Its connections stop working.`)) return;
    try { await api.del(`/custom-connectors/${a.id}`); done(`${a.name} removed`); }
    catch (e) {
      if (e.status === 409 && window.confirm(`${e.message}\n\nRemove it anyway? Those steps will fail until you replace them.`)) { await api.del(`/custom-connectors/${a.id}?force=true`); done(`${a.name} removed`); }
      else if (e.status !== 409) toast(e.message, 'error');
    }
  };
  const apps = data?.apps || [];
  const mayManage = (a) => (a.shared ? data?.canManageShared : canEdit);
  return (
    <section className="panel custom-apps" aria-labelledby="custom-apps-h" data-tour="custom-apps">
      <div className="panel-h">
        <div><div className="row" style={{ gap: 8 }}><h2 id="custom-apps-h">Custom apps</h2><span className="badge plain">Advanced</span></div><p className="small muted">Add any API that has an OpenAPI description, or an Activepieces integration. They appear in the step library like built-in apps.</p></div>
        <div className="row">
          {canEdit && <button className="btn" onClick={() => setModal({ kind: 'openapi' })}><FileCode2 size={15} /> Import an API</button>}
          {user.isAdmin && <button className="btn" onClick={() => setModal({ kind: 'pieces' })}><Puzzle size={15} /> Activepieces</button>}
        </div>
      </div>
      {data && !apps.length && <div className="empty compact"><p>No custom apps yet. If a tool has a REST API with an OpenAPI (Swagger) file, you can connect it in a minute.</p></div>}
      {apps.length > 0 && <div className="table-wrap"><table className="t"><thead><tr><th>App</th><th>Type</th><th>Actions</th><th>Used by</th><th>Source</th><th /></tr></thead>
        <tbody>{apps.map((a) => (
          <tr key={a.id} className={a.enabled ? '' : 'muted-row'}>
            <td><div className="row"><AppIcon connector={connectorById[a.id] || { icon: a.kind === 'openapi' ? 'braces' : 'puzzle', color: a.kind === 'openapi' ? '#475569' : '#6e41e2' }} size={26} />
              <div><b>{a.name}</b>{!a.enabled && <span className="badge plain">off</span>}{a.shared && <span className="badge plain" title="Available in every workspace">all workspaces</span>}
                {a.warnings?.length > 0 && <div className="small muted" title={a.warnings.join('\n')}>{a.warnings.length} import note{a.warnings.length > 1 ? 's' : ''}</div>}</div></div></td>
            <td className="small">{a.kind === 'openapi' ? 'OpenAPI' : 'Activepieces'}{a.version ? <span className="muted"> · v{a.version}</span> : ''}</td>
            <td className="small">{a.actions}{a.triggers ? <span className="muted" title="Piece triggers are not used — start workflows with Schedule or Webhook"> (+{a.triggers} unused triggers)</span> : ''}</td>
            <td className="small">{a.usedBy ? `${a.usedBy} workflow${a.usedBy > 1 ? 's' : ''}` : '—'}</td>
            <td className="small muted src">{a.source}<div>{ago(a.updatedAt)}</div></td>
            <td><div className="row" style={{ justifyContent: 'flex-end' }}>
              {a.enabled && canEdit && connectorById[a.id]?.auth && <button className="btn sm" onClick={() => onConnect(a.id)}>Connect</button>}
              {mayManage(a) && a.kind === 'openapi' && <button className="btn sm" onClick={() => setModal({ kind: 'openapi', app: a })}><RefreshCw size={13} /> Re-import</button>}
              {mayManage(a) && <button className="btn sm" onClick={() => toggle(a)}>{a.enabled ? 'Turn off' : 'Turn on'}</button>}
              {mayManage(a) && <button className="btn sm danger" onClick={() => remove(a)}>Remove</button>}
            </div></td>
          </tr>))}</tbody></table></div>}
      {modal?.kind === 'openapi' && <ImportApiModal existing={modal.app} canShare={data?.canManageShared} onClose={() => setModal(null)} onDone={done} />}
      {modal?.kind === 'pieces' && <PiecesModal onClose={() => setModal(null)} onDone={done} />}
    </section>
  );
}

function ImportApiModal({ existing, canShare, onClose, onDone }) {
  const { ws } = useApp();
  const toast = useToast();
  const [src, setSrc] = useState('url');
  const [url, setUrl] = useState(existing?.source?.startsWith('http') ? existing.source : '');
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const [busy, setBusy] = useState(false);
  const [pv, setPv] = useState(null);
  const [sel, setSel] = useState(new Set());
  const [q, setQ] = useState('');
  const [form, setForm] = useState({ name: '', baseUrl: '', shared: false, auth: null });
  const body = () => (src === 'url' ? { url } : { spec: text, fileName: fileName || undefined });
  const preview = async () => {
    setBusy(true);
    try {
      const r = await api.post('/custom-connectors/openapi/preview', { workspaceId: ws.id, ...body() });
      setPv(r); setSel(new Set(r.operations.filter((o) => !o.deprecated).map((o) => o.id)));
      setForm({ name: existing?.name || r.title, baseUrl: existing?.baseUrl || r.baseUrl || '', shared: false, auth: r.auth });
    } catch (e) { toast(e.message, 'error'); }
    setBusy(false);
  };
  const onFile = async (file) => { if (!file) return; if (file.size > 5 * 1024 * 1024) return toast('That file is over 5 MB', 'error'); setFileName(file.name); setText(await file.text()); };
  const groups = useMemo(() => {
    const g = {};
    for (const o of pv?.operations || []) if (!q || `${o.method} ${o.path} ${o.summary} ${o.tag}`.toLowerCase().includes(q.toLowerCase())) (g[o.tag] ||= []).push(o);
    return Object.entries(g);
  }, [pv, q]);
  const toggleAll = (ops, on) => setSel((s) => { const n = new Set(s); ops.forEach((o) => (on ? n.add(o.id) : n.delete(o.id))); return n; });
  const save = async () => {
    setBusy(true);
    try {
      const payload = { workspaceId: ws.id, ...body(), name: form.name, baseUrl: form.baseUrl, include: [...sel], auth: form.auth, shared: form.shared };
      if (existing) {
        const r = await api.put(`/custom-connectors/${existing.id}/openapi`, payload);
        onDone(r.removedOperations.length ? `Updated — ${r.removedOperations.length} operation(s) removed${r.affectedWorkflows.length ? `; check ${r.affectedWorkflows.map((w) => w.name).join(', ')}` : ''}` : `${form.name} updated`);
      } else { await api.post('/custom-connectors/openapi', payload); onDone(`${form.name} added — create a connection to start using it`); }
    } catch (e) { toast(e.message, 'error'); setBusy(false); }
  };
  const a = form.auth;
  const setAuth = (patch) => setForm((f) => ({ ...f, auth: { ...f.auth, ...patch } }));
  return (
    <Modal title={existing ? `Re-import ${existing.name}` : 'Import an API'} onClose={onClose} wide
      footer={pv ? <><button className="btn" onClick={() => setPv(null)} disabled={busy}>Back</button><button className="btn primary" onClick={save} disabled={busy || !sel.size || !form.name}>{busy ? 'Saving…' : `${existing ? 'Update' : 'Import'} ${sel.size} action${sel.size === 1 ? '' : 's'}`}</button></>
        : <><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={preview} disabled={busy || (src === 'url' ? !url : !text)}>{busy ? 'Reading…' : 'Preview'}</button></>}>
      {!pv ? (<>
        <p className="small muted" style={{ marginTop: 0 }}>Point ForxFlow at the API's OpenAPI 3 or Swagger 2 document (JSON or YAML). Most APIs publish one, often at <code>/openapi.json</code>, <code>/swagger.json</code> or in their developer docs.</p>
        <div className="seg" role="tablist" aria-label="Source">
          {[['url', Link2, 'From a URL'], ['file', Upload, 'Upload a file'], ['paste', ClipboardPaste, 'Paste it']].map(([k, I, l]) => <button key={k} role="tab" aria-selected={src === k} className={src === k ? 'on' : ''} onClick={() => setSrc(k)}><I size={14} /> {l}</button>)}
        </div>
        {src === 'url' && <label className="field"><span className="lbl">Document URL</span><input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://api.example.com/openapi.json" autoFocus />
          <span className="hint">Downloaded by the server, under the same network rules as workflows (private addresses need allow-listing).</span></label>}
        {src === 'file' && <label className="field"><span className="lbl">OpenAPI file</span><input type="file" accept=".json,.yaml,.yml,application/json,text/yaml" onChange={(e) => onFile(e.target.files?.[0])} />{fileName && <span className="hint">{fileName} · {Math.round(text.length / 1024)} KB</span>}</label>}
        {src === 'paste' && <label className="field"><span className="lbl">OpenAPI document</span><textarea className="code" rows={12} value={text} onChange={(e) => setText(e.target.value)} placeholder={'openapi: 3.0.3\ninfo:\n  title: My API\n…'} spellCheck={false} /></label>}
      </>) : (<div className="import-grid">
        <div>
          <label className="field"><span className="lbl">App name</span><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
          <label className="field"><span className="lbl">Base URL</span>
            <input value={form.baseUrl} list="oa-servers" onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} placeholder="https://api.example.com/v1" />
            <datalist id="oa-servers">{pv.servers.map((s) => <option key={s} value={s} />)}</datalist>
            <span className="hint">The default for new connections. Each connection can override it (dev, staging, prod).</span></label>
          <label className="field"><span className="lbl">Sign-in</span>
            <select value={a?.type || 'none'} onChange={(e) => { const opt = pv.authOptions.find((o) => o.type === e.target.value); setForm({ ...form, auth: opt || { type: e.target.value, ...(e.target.value === 'apiKey' ? { in: 'header', name: 'X-API-Key' } : {}) } }); }}>
              {[['none', 'None'], ['apiKey', 'API key'], ['bearer', 'Bearer token'], ['basic', 'Username and password'], ['oauth2', 'OAuth 2.0 (sign in with the app)'], ['clientCredentials', 'OAuth 2.0 client credentials']]
                .filter(([k]) => k !== 'oauth2' || pv.authOptions.some((o) => o.type === 'oauth2')).filter(([k]) => k !== 'clientCredentials' || pv.authOptions.some((o) => o.type === 'clientCredentials'))
                .map(([k, l]) => <option key={k} value={k}>{l}{pv.auth.type === k ? ' (from the document)' : ''}</option>)}
            </select></label>
          {a?.type === 'apiKey' && <div className="row"><label className="field" style={{ flex: 2 }}><span className="lbl">Key name</span><input value={a.name} onChange={(e) => setAuth({ name: e.target.value })} /></label>
            <label className="field" style={{ flex: 1 }}><span className="lbl">Sent in</span><select value={a.in} onChange={(e) => setAuth({ in: e.target.value })}><option value="header">Header</option><option value="query">Query</option></select></label></div>}
          {canShare && !existing && <label className="row small" style={{ marginBottom: 12 }}><input type="checkbox" checked={form.shared} onChange={(e) => setForm({ ...form, shared: e.target.checked })} /> Make available in every workspace</label>}
          {pv.testOperation && <p className="hint">Connections are tested with <code>{pv.operations.find((o) => o.id === pv.testOperation)?.method.toUpperCase()} {pv.operations.find((o) => o.id === pv.testOperation)?.path}</code>.</p>}
          {pv.warnings.length > 0 && <div className="callout warn small"><b>Import notes</b><ul>{pv.warnings.slice(0, 6).map((w) => <li key={w}>{w}</li>)}</ul></div>}
        </div>
        <div className="ops">
          <div className="spread" style={{ marginBottom: 8 }}><input type="search" placeholder={`Filter ${pv.operations.length} operations`} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter operations" />
            <span className="small muted">{sel.size} selected</span></div>
          <div className="ops-list">
            {groups.map(([tag, ops]) => (<div key={tag} className="ops-group">
              <div className="spread ops-tag"><b>{tag}</b><span><button type="button" className="link" onClick={() => toggleAll(ops, true)}>all</button> · <button type="button" className="link" onClick={() => toggleAll(ops, false)}>none</button></span></div>
              {ops.map((o) => <label key={o.id} className={`op ${o.deprecated ? 'dep' : ''}`}><input type="checkbox" checked={sel.has(o.id)} onChange={(e) => toggleAll([o], e.target.checked)} />
                <span className={`badge ${METHOD_TONE[o.method]}`}>{o.method.toUpperCase()}</span><code>{o.path}</code><span className="small muted">{o.summary}{o.deprecated ? ' · deprecated' : ''}</span></label>)}
            </div>))}
          </div>
        </div>
      </div>)}
    </Modal>
  );
}

function PiecesModal({ onClose, onDone }) {
  const toast = useToast();
  const { data, reload } = useLoad(() => api.get('/custom-connectors/pieces'), []);
  const [pkg, setPkg] = useState('@activepieces/piece-');
  const [version, setVersion] = useState('');
  const [busy, setBusy] = useState(null);
  const install = async (p, v) => {
    setBusy(`${p}@${v}`);
    try { const r = await api.post('/custom-connectors/pieces', { package: p, version: v }); onDone(r.upgradedFrom ? `${r.app.name} upgraded from ${r.upgradedFrom} to ${v}` : `${r.app.name} added with ${r.app.actions} actions`); }
    catch (e) { toast(e.message, 'error'); setBusy(null); reload(); }
  };
  return (
    <Modal title="Activepieces integrations" onClose={onClose} wide footer={<button className="btn" onClick={onClose}>Close</button>}>
      <p className="small muted" style={{ marginTop: 0 }}>Activepieces publishes hundreds of open-source (MIT) integrations as npm packages. ForxFlow runs each one in an isolated process with no access to your files, server secrets or private network.
        {' '}<a href="https://www.activepieces.com/pieces" target="_blank" rel="noreferrer">Browse integrations <ExternalLink size={12} /></a></p>
      {data?.onDisk?.length > 0 && (<><h3 className="h3">Ready to turn on</h3><p className="small muted">Already on this server (for example, built into the container image).</p>
        <div className="list">{data.onDisk.map((p) => <div className="list-item spread" key={p.dir}><div><code>{p.pkg}</code> <span className="muted small">v{p.version}{p.readOnly ? ' · built in' : ''}</span></div>
          <button className="btn sm primary" disabled={!!busy} onClick={() => install(p.pkg, p.version)}>{busy === `${p.pkg}@${p.version}` ? 'Turning on…' : 'Turn on'}</button></div>)}</div></>)}
      <h3 className="h3">Install from npm</h3>
      {data && !data.installEnabled ? <div className="callout small">Installing at runtime is turned off on this server. Add pieces to the container image instead (see the integration guide, section 8c).</div> : (<>
        <div className="row">
          <label className="field" style={{ flex: 3 }}><span className="lbl">Package</span><input value={pkg} onChange={(e) => setPkg(e.target.value.trim())} placeholder="@activepieces/piece-trello" spellCheck={false} /></label>
          <label className="field" style={{ flex: 1 }}><span className="lbl">Exact version</span><input value={version} onChange={(e) => setVersion(e.target.value.trim())} placeholder="0.9.0" spellCheck={false} /></label>
        </div>
        <p className="hint">Find the current version on npmjs.com or with <code>npm view {pkg || '@activepieces/piece-trello'} version</code>. Exact versions keep every server identical; install scripts never run. Allowed: {data?.allow?.join(', ')}.</p>
        <button className="btn primary" disabled={!!busy || !/^@?[\w.-]+(\/[\w.-]+)?$/.test(pkg) || !/^\d+\.\d+\.\d+/.test(version)} onClick={() => install(pkg, version)}>{busy === `${pkg}@${version}` ? 'Installing…' : 'Install'}</button>
      </>)}
      {data?.installed?.length > 0 && (<><h3 className="h3">Installed</h3><div className="list">{data.installed.map((p) => <div className="list-item spread" key={p.id}><div><b>{p.name}</b> <span className="muted small">{p.source} · {p.actions} actions{p.usedBy ? ` · used by ${p.usedBy}` : ''}</span></div>
        <span className="small muted">To upgrade, install a newer version above.</span></div>)}</div></>)}
    </Modal>
  );
}
