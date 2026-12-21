import { parseInventory, MAX_BYTES, comparePlain, plainVersion, vulnURL, compareInventories } from './model.mjs';

const $ = id => document.getElementById(id);
const batchURL = 'https://api.osv.dev/v1/querybatch';
const pageSize = 30;
let inventory, page = 0, scanTask, releaseTasks = new Map(), scanAt, baseline, comparison, baselineRead = 0;
const selected = new Set(), results = new Map(), releases = new Map();

function node(tag, content, className) {
  const el = document.createElement(tag);
  if (content !== undefined) el.textContent = content;
  if (className) el.className = className;
  return el;
}
function report(id, text, error = false) {
  $(id).textContent = text;
  $(id).dataset.error = String(error);
}
async function fetchJSON(url, signal, body) {
  const r = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    method: body ? 'POST' : 'GET',
    headers: body ? {'Content-Type':'application/json'} : undefined,
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'omit',
  });
  if (!r.ok) throw new Error(r.status === 429 ? 'Rate limited. Try checking smaller groups.' : 'Service returned HTTP ' + r.status + '.');
  return r.json();
}

function openInventory(next) {
  scanTask?.abort();
  scanTask = null;
  for (const task of releaseTasks.values()) task.abort();
  releaseTasks = new Map();
  selected.clear();
  results.clear();
  releases.clear();
  scanAt = null;
  inventory = next;
  baseline = comparison = null;
  baselineRead++;
  $('baseline-file').value = '';
  $('baseline-removed').replaceChildren();
  $('change-filter').value = '';
  $('change-filter').disabled = true;
  report('baseline-status', 'No earlier inventory loaded.');
  page = 0;
  for (const row of next.packages) selected.add(row.key);
  $('filter').value = '';
  $('finding').value = '';
  $('inventory').hidden = !next.packages.length;
  $('inventory-count').textContent = next.packages.length + ' exact versions';
  report('open-status', next.format + ' · ' + next.packages.length + ' exact entries · ' + next.duplicate + ' duplicates joined · ' + next.skipped + ' non-exact or unsupported entries skipped.', !next.packages.length);
  report('scan-status','Ready. The selected rows below are the request preview.');
  render();
  if (next.packages.length) $('inventory-title').focus();
}

function load(text, name) {
  try { openInventory(parseInventory(text, name)); }
  catch (error) { report('open-status', error.message, true); }
}

function filteredRows() {
  const tokens = $('filter').value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const finding = $('finding').value, change = $('change-filter').value;
  return (inventory?.packages ?? []).filter(row => {
    const status = !results.has(row.key) ? 'unchecked' : results.get(row.key).length ? 'vulnerable' : 'checked';
    return (!finding || finding === status) && (!change || comparison?.changes.get(row.key) === change) && tokens.every(token => (row.ecosystem+' '+row.name+' '+row.version+' '+row.scope).toLowerCase().includes(token));
  });
}

// Filters change visibility only. Count selected rows across the entire file.
function preview(rows) {
  const matches = rows.filter(row => selected.has(row.key)).length;
  const hidden = selected.size - matches;
  $('filtered-count').textContent = rows.length + ' matching filters · ' + matches + ' selected among matches';
  $('selection').textContent = selected.size + ' of ' + inventory.packages.length + ' selected for OSV' +
    (hidden ? ' · ' + hidden + ' outside these filters. Use “Select only matches” to replace your selection.' : '.');
  $('selection').classList.toggle('outside', hidden > 0);
  $('clear-selection').disabled = !selected.size;
  $('select-only').disabled = !rows.length;
}

function setControls() {
  $('scan').disabled = !selected.size || !!scanTask;
  $('scan').textContent = 'Check ' + selected.size + ' selected on OSV';
  $('cancel').hidden = !scanTask;
}

function render() {
  if (!inventory) return;
  const rows = filteredRows();
  const pages = Math.ceil(rows.length / pageSize);
  page = Math.min(page, Math.max(0,pages-1));
  const shown = rows.slice(page*pageSize,(page+1)*pageSize);
  preview(rows);
  $('select-filtered').disabled = !rows.length;
  $('deselect-filtered').disabled = !rows.length;
  $('rows').replaceChildren(...shown.map(renderRow));
  if (!shown.length) {
    const empty = node('td','No packages match those filters.');
    empty.colSpan = 4;
    const tr = node('tr');
    tr.append(empty);
    $('rows').append(tr);
  }
  $('pagination').hidden = pages < 2;
  $('page').textContent = 'Page ' + (page+1) + ' of ' + pages;
  $('previous').disabled = page === 0;
  $('next').disabled = page+1 >= pages;
  setControls();
}

function renderRow(row) {
  const tr = node('tr'), choice = node('td'), info = node('td'), findings = node('td'), latest = node('td');
  const checkbox = node('input');
  checkbox.type = 'checkbox';
  checkbox.checked = selected.has(row.key);
  checkbox.setAttribute('aria-label','Include ' + row.name + ' ' + row.version + ' in OSV checks');
  checkbox.addEventListener('change', () => {
    if (checkbox.checked) selected.add(row.key); else selected.delete(row.key);
    preview(filteredRows());
    setControls();
  });
  choice.append(checkbox);
  choice.append(node('span','Include in OSV check','mobile-label'));
  findings.dataset.label = 'Advisories';
  latest.dataset.label = 'Release';
  info.append(node('strong',row.name),node('span',row.ecosystem + ' · ' + row.version + ' · ' + row.scope,'muted'));
  if (comparison) {
    const change = comparison.changes.get(row.key);
    info.append(node('span', {added:'New package', changed:'New version', unchanged:'Unchanged version'}[change], 'badge'));
  }
  const records = results.get(row.key);
  if (records?.length) {
    const details = node('details');
    details.append(node('summary', records.length + (records.length === 1 ? ' advisory' : ' advisories')));
    const list = node('ul',undefined,'list');
    for (const item of records) {
      const a = node('a',item);
      a.href = vulnURL(item);
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      const li = node('li');
      li.append(a);
      list.append(li);
    }
    details.append(list);
    findings.append(node('span','OSV match','badge warn'),details);
  } else findings.textContent = records ? 'No OSV match' : 'Unchecked';
  const release = releases.get(row.key);
  if (release?.version) {
    const compare = comparePlain(row.version,release.version);
    latest.append(node('strong',release.version),node('span',compare === -1 ? 'A newer numeric release exists' : 'Registry release', compare === -1 ? 'badge warn':'muted'));
  } else {
    const button = node('button',release ? 'Retry release check' : 'Check release');
    button.disabled = releaseTasks.has(row.key);
    if (button.disabled) button.textContent = 'Checking…';
    button.title = 'Send this package name to ' + (row.ecosystem === 'Packagist' ? 'Packagist' : 'deps.dev');
    button.addEventListener('click',()=>checkRelease(row));
    latest.append(button);
    if (release?.error) latest.append(node('span',release.error,'muted'));
  }
  tr.append(choice,info,findings,latest);
  return tr;
}

async function checkRelease(row) {
  const task = new AbortController();
  releaseTasks.set(row.key,task);
  render();
  try {
    let version;
    if (row.ecosystem === 'Packagist') {
      const path = row.name.split('/').map(encodeURIComponent).join('/');
      const data = await fetchJSON('https://packagist.org/packages/' + path + '.json',task.signal);
      const history = Object.values(data?.package?.versions ?? {});
      version = history.map(record=>record.version).filter(ver=>plainVersion(ver)).sort((a,b)=>comparePlain(b,a))[0];
    } else {
      const service = row.ecosystem === 'npm' ? 'npm' : 'pypi';
      const data = await fetchJSON('https://api.deps.dev/v3/systems/' + service + '/packages/' + encodeURIComponent(row.name),task.signal);
      version = data?.versions?.find(record=>record.isDefault)?.versionKey?.version;
    }
    if (typeof version !== 'string' || !version) throw new Error('Registry release unavailable.');
    if (!task.signal.aborted) releases.set(row.key,{version});
  } catch (error) {
    if (!task.signal.aborted) releases.set(row.key,{error:error.name === 'TimeoutError' ? 'Release check timed out.' : error.message});
  } finally {
    if (releaseTasks.get(row.key) === task) {
      releaseTasks.delete(row.key);
      render();
    }
  }
}

async function batch(group, signal) {
  const found = new Map(group.map(row=>[row.key,new Set()]));
  let queue = group.map(row=>({row,query:{package:{name:row.name,ecosystem:row.ecosystem},version:row.version}}));
  for (let iteration=0; queue.length; iteration++) {
    if (iteration === 15) throw new Error('OSV pagination exceeded the request limit.');
    const data = await fetchJSON(batchURL,signal,{queries:queue.map(item=>item.query)});
    if (!Array.isArray(data?.results) || data.results.length !== queue.length) throw new Error('OSV returned an unexpected batch response.');
    const next = [];
    for (let i=0; i<queue.length; i++) {
      const {row,query} = queue[i], result = data.results[i];
      if (!result || typeof result !== 'object') throw new Error('OSV returned an invalid result.');
      for (const advisory of result.vulns ?? []) {
        if (typeof advisory?.id === 'string' && advisory.id.length <= 200) found.get(row.key).add(advisory.id);
      }
      if (result.next_page_token) next.push({row,query:{...query,page_token:result.next_page_token}});
    }
    queue = next;
  }
  return found;
}
async function scan() {
  if (scanTask || !selected.size) return;
  const rows = inventory.packages.filter(row=>selected.has(row.key));
  const task = new AbortController();
  scanTask = task;
  scanAt = new Date().toISOString();
  let checked = 0;
  setControls();
  try {
    for (let i=0;i<rows.length;i+=75) {
      report('scan-status','Checking ' + checked + ' of ' + rows.length + ' selected package versions…');
      const found = await batch(rows.slice(i,i+75),task.signal);
      if (task.signal.aborted || scanTask !== task) return;
      for (const [key,value] of found) results.set(key,[...value].sort());
      checked += found.size;
      render();
    }
    const matches = rows.filter(row=>results.get(row.key)?.length).length;
    report('scan-status','Checked ' + checked + ' selected versions · ' + matches + ' with OSV matches.');
  } catch (error) {
    if (scanTask !== task) return;
    const message = task.signal.aborted ? 'Check cancelled.' : error.name==='TimeoutError' ? 'OSV timed out.' : error.message;
    report('scan-status',message+' Finished '+checked+' of '+rows.length+' selected versions.', !task.signal.aborted);
  } finally {
    if (scanTask === task) { scanTask = null; setControls(); }
  }
}

function exportReport() {
  const blob = new Blob([JSON.stringify({
    format: inventory.format, scannedAt: scanAt, skipped: inventory.skipped,
    ...(inventory.source ? { source: inventory.source } : {}),
    packages: inventory.packages.map(({key,...row})=>({...row,advisories:results.get(key) ?? null,registryRelease:releases.get(key)?.version ?? null})),
    comparison: comparison ? {baselineFormat:baseline.format, ...(baseline.source ? { baselineSource: baseline.source } : {}), baselineSkipped:baseline.skipped,
      currentVersions:inventory.packages.map(row=>({ecosystem:row.ecosystem,name:row.name,version:row.version,status:comparison.changes.get(row.key)})),
      removedVersions:comparison.removed} : null,
  },null,2)], {type:'application/json'});
  const url = URL.createObjectURL(blob);
  const a = node('a');
  a.href = url;
  a.download = 'dependency-xray-report.json';
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function useBaseline(next) {
  if (!next.packages.length) throw new Error('The earlier file has no supported exact versions.');
  if (next.format !== inventory.format) throw new Error('Use the same file format for both inventories.');
  baseline = next;
  comparison = compareInventories(inventory.packages, baseline.packages);
  const counts = [...comparison.changes.values()].reduce((total, status) => {
    total[status] = (total[status] ?? 0) + 1;
    return total;
  }, {});
  report('baseline-status', `${counts.added ?? 0} new packages · ${counts.changed ?? 0} new versions · ${counts.unchanged ?? 0} unchanged versions · ${comparison.removed.length} earlier versions no longer present. Earlier file skipped ${baseline.skipped} entries.`);
  const details = node('details');
  details.append(node('summary', 'Earlier versions no longer present (' + comparison.removed.length + ')'));
  const list = node('ul', undefined, 'list');
  for (const row of comparison.removed) list.append(node('li', row.ecosystem + ' · ' + row.name + ' ' + row.version + ' · ' + row.status));
  details.append(list);
  $('baseline-removed').replaceChildren(details);
  $('change-filter').disabled = false;
  page = 0;
  render();
}

let fileRead = 0;
$('baseline-file').addEventListener('change', async event => {
  const file = event.target.files[0], attempt = ++baselineRead;
  if (!file) return;
  baseline = comparison = null;
  $('baseline-removed').replaceChildren();
  $('change-filter').value = '';
  $('change-filter').disabled = true;
  render();
  if (file.size > MAX_BYTES) { report('baseline-status','The earlier file exceeds the 4 MiB limit.',true); return; }
  try {
    const text = await file.text();
    if (attempt !== baselineRead) return;
    const next = parseInventory(text, file.name);
    useBaseline(next);
  } catch (error) {
    if (attempt === baselineRead) report('baseline-status', error.message || 'The earlier file could not be read.', true);
  }
});
async function readFile(file) {
  const attempt = ++fileRead;
  if (!file) return;
  if (file.size > MAX_BYTES) { report('open-status','The manifest exceeds the 4 MiB limit.',true); return; }
  try { const text = await file.text(); if (attempt === fileRead) load(text,file.name); }
  catch { if (attempt === fileRead) report('open-status','The file could not be read.',true); }
}
$('file').addEventListener('change', event => readFile(event.target.files[0]));
const drop = $('drop');
for (const event of ['dragover','drop']) drop.addEventListener(event, e => {
  e.preventDefault();
  drop.classList.toggle('over', event==='dragover');
  if (event==='drop') {
    const files = e.dataTransfer.files;
    if (files.length!==1) {
      report('open-status','Drop one file at a time. Open the newer file first.',true);
      return;
    }
    $('file').files=files;
    readFile(files[0]);
  }
});
drop.addEventListener('dragleave',()=>drop.classList.remove('over'));
$('paste').addEventListener('submit',event=>{event.preventDefault();fileRead++;$('file').value='';load(event.currentTarget.elements.text.value);});
async function pipInventory(version) {
  const response = await fetch(`./sources/pip-${version}-vendor.txt`);
  if (!response.ok) throw new Error("The archived pip package list could not be opened.");
  const result = parseInventory(await response.text(), 'requirements.txt');
  result.source = `pip ${version} · src/pip/_vendor/vendor.txt`;
  return result;
}

$('pip-comparison').addEventListener('click', async () => {
  const attempt = ++fileRead;
  report('open-status', 'Opening the two pip package lists…');
  try {
    const [earlier, current] = await Promise.all([pipInventory('25.3'), pipInventory('26.3')]);
    if (attempt !== fileRead) return;
    $('file').value='';
    openInventory(current);
    useBaseline(earlier);
    report('open-status', `pip 26.3 · ${current.packages.length} pinned packages, compared with pip 25.3.`);
  } catch (error) {
    if (attempt === fileRead) report('open-status', error.message, true);
  }
});
$('scan').addEventListener('click',scan);
$('cancel').addEventListener('click',()=>scanTask?.abort());
$('export').addEventListener('click',exportReport);
for (const id of ['filter','finding','change-filter']) $(id).addEventListener('input',()=>{page=0;render();});
$('select-only').addEventListener('click',()=>{
  selected.clear();
  for (const row of filteredRows()) selected.add(row.key);
  render();
});
$('reset-filters').addEventListener('click',()=>{
  for (const id of ['filter','finding','change-filter']) $(id).value='';
  page=0;
  render();
  $('filter').focus();
});
$('clear-selection').addEventListener('click',()=>{selected.clear();render();$('filter').focus();});
$('select-filtered').addEventListener('click',()=>{for (const row of filteredRows()) selected.add(row.key);render();});
$('deselect-filtered').addEventListener('click',()=>{for (const row of filteredRows()) selected.delete(row.key);render();});
$('previous').addEventListener('click',()=>{if(page){page--;render();$('packages').focus();}});
$('next').addEventListener('click',()=>{page++;render();$('packages').focus();});
