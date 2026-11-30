(() => {
  const byId = id => document.getElementById(id);
  const fileInput = byId('roster-file');
  const drawButton = byId('draw-student');
  const quantity = byId('draw-quantity');
  const projectButton = byId('show-projection');
  const resetButton = byId('reset-round');
  const historyRows = byId('history-rows');
  const editDialog = byId('edit-record');
  const editId = byId('edit-id');
  const editName = byId('edit-name');
  const saveButton = byId('save-record');
  const cancelButton = byId('cancel-edit');
  const projection = byId('draw-projection');
  const fullscreen = byId('fullscreen-projection');
  const status = byId('draw-status');
  const editError = byId('edit-error');
  const timeFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium' });

  const database = openDatabase();
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('hhu-dc-classroom-draw') : null;
  let state = { roster: [], history: [] };
  let busy = false;
  let loaded = false;
  let editing;
  let projectedBatch;

  function openDatabase() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('hhu-dc-classroom-draw', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('state');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function accessState(change) {
    const db = await database;
    return new Promise((resolve, reject) => {
      const transaction = db.transaction('state', change ? 'readwrite' : 'readonly');
      const store = transaction.objectStore('state');
      const request = store.get('draw');
      let result;
      let error;
      request.onsuccess = () => {
        const current = request.result ?? { roster: [], history: [] };
        try {
          result = change ? change(current) : current;
          if (change) store.put(result, 'draw');
        } catch (cause) {
          error = cause;
          transaction.abort();
        }
      };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(error ?? transaction.error);
    });
  }

  function setMessage(element, message, failed = false) {
    element.textContent = message;
    element.toggleAttribute('data-error', failed);
  }

  function availableStudents({ roster, history, roundId }) {
    const roundHistory = roundId ? history.filter(record => record.roundId === roundId) : history;
    const drawn = new Set(roundHistory.map(record => record.id));
    const former = new Set(roundHistory.flatMap(record => record.formerIdentities ?? []).map(student => JSON.stringify([student.id, student.name])));
    return roster.filter(student => !student.excludedByExcel && !drawn.has(student.id) && !former.has(JSON.stringify([student.id, student.name])));
  }

  function renderControls() {
    const ready = loaded && !busy;
    const remaining = availableStudents(state).length;
    const count = Math.min(Number(quantity.value), remaining);
    fileInput.disabled = !ready;
    quantity.disabled = !ready;
    drawButton.disabled = !ready || !remaining;
    drawButton.textContent = `随机抽 ${count || quantity.value} 人`;
    resetButton.disabled = !ready || !state.history.length;
    projectButton.disabled = !ready || !state.history.length;
    historyRows.querySelectorAll('button').forEach(button => { button.disabled = !ready; });
  }

  function personItem({ id, name }) {
    const item = document.createElement('li');
    const title = document.createElement('strong');
    const identifier = document.createElement('span');
    title.textContent = name;
    identifier.textContent = id;
    item.append(title, ' ', identifier);
    return item;
  }

  function recordRow(record) {
    const row = document.createElement('tr');
    for (const value of [record.id, record.name, timeFormat.format(record.drawnAt)]) {
      row.insertCell().textContent = value;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button secondary draw-edit';
    button.dataset.record = record.key;
    button.textContent = '编辑';
    button.setAttribute('aria-label', `编辑 ${record.name} ${record.id} 的抽签记录`);
    row.insertCell().append(button);
    return row;
  }

  function render() {
    const remaining = availableStudents(state).length;
    const lastBatch = state.history.at(-1)?.batch;
    const recent = state.history.filter(record => record.batch === lastBatch);
    byId('roster-count').textContent = state.roster.length;
    byId('remaining-count').textContent = remaining;
    byId('drawn-count').textContent = state.history.length;
    const excluded = byId('excel-excluded');
    excluded.hidden = !state.roundId;
    excluded.textContent = state.roundId ? `本次名单中，Excel 标记已抽中 ${state.roster.filter(student => student.excludedByExcel).length} 人。` : '';
    byId('draw-result-label').textContent = recent.length
      ? `最近一轮抽出 ${recent.length} 人${remaining ? '' : ' · 待抽名单已空'}`
      : remaining ? '名单已就绪' : state.roster.length ? '待抽名单已空' : '请先导入名单';
    const people = byId('draw-people');
    people.replaceChildren(...recent.map(personItem));
    people.hidden = !recent.length;
    if (projection.open) renderProjection();
    byId('draw-table').hidden = !state.history.length;
    byId('empty-history').hidden = !!state.history.length;
    historyRows.replaceChildren(...[...state.history].reverse().map(recordRow));
    renderControls();
  }

  function renderProjection() {
    const people = state.history.filter(record => record.batch === projectedBatch);
    if (!people.length && projection.open) projection.close();
    byId('projection-people').replaceChildren(...people.map(personItem));
  }

  function showProjection(batch) {
    if (!state.history.some(record => record.batch === batch)) return;
    projectedBatch = batch;
    renderProjection();
    projection.showModal();
  }

  async function refresh() {
    try {
      state = await accessState();
      loaded = true;
      render();
    } catch {
      loaded = false;
      renderControls();
      setMessage(status, '无法读取浏览器中的名单和抽签记录。请检查此网站的存储权限。', true);
    }
  }

  class DrawError extends Error {}

  async function perform(action, feedback = status) {
    if (!loaded || busy) return false;
    busy = true;
    renderControls();
    setMessage(feedback, '');
    try {
      const saved = await action();
      state = saved;
      channel?.postMessage('changed');
      render();
      return saved;
    } catch (error) {
      setMessage(feedback, error instanceof DrawError ? error.message : '无法保存到浏览器，请检查此网站的存储权限并重试。', true);
      return false;
    } finally {
      busy = false;
      renderControls();
    }
  }

  function cellText(cell) {
    return cell?.v == null ? '' : String(cell.v).trim();
  }

  function studentId(cell, rowNumber) {
    if (cell?.t !== 'n') return cellText(cell);
    if (!Number.isSafeInteger(cell.v) || cell.v < 0 || cell.v >= 1e15) {
      throw new DrawError(`第 ${rowNumber} 行的学号无法准确读取。请在 Excel 中把学号设为文本并核对后再导入。`);
    }
    return /^0\d+$/.test(cell.w) ? cell.w : String(cell.v);
  }

  async function readRoster(file) {
    if (!/\.xlsx?$/i.test(file.name)) throw new DrawError('请选择 .xlsx 或 .xls 格式的 Excel 名单。');
    if (!window.XLSX) throw new DrawError('Excel 读取组件未加载，请刷新网页后重试。');
    let rows;
    try {
      const workbook = XLSX.read(await file.arrayBuffer(), { sheets: 0, dense: true, cellFormula: false });
      rows = workbook.Sheets[workbook.SheetNames[0]]?.['!data'] ?? [];
    } catch {
      throw new DrawError('无法读取这份 Excel 文件。请检查文件是否损坏或受到密码保护。');
    }
    const students = new Map();
    let firstRow = true;
    let statusColumn = -1;
    rows.forEach((row, index) => {
      const [idCell, nameCell] = row;
      const id = studentId(idCell, index + 1);
      const name = cellText(nameCell);
      if (!id && !name) return;
      const isHeader = firstRow && /^(学号|学生学号|student\s*id|id)$/i.test(id) && /^(姓名|学生姓名|name|student\s*name)$/i.test(name);
      firstRow = false;
      if (isHeader) {
        statusColumn = row.findIndex((cell, column) => column > 1 && cellText(cell).replace(/\s/g, '') === '是否被抽中过');
        return;
      }
      if (!id || !name || idCell.t === 'e' || nameCell.t === 'e') {
        throw new DrawError(`第 ${index + 1} 行需要填写有效的学号和姓名。`);
      }
      const marked = statusColumn < 0 ? '' : cellText(row[statusColumn]);
      if (marked && marked !== '是' && marked !== '否') {
        throw new DrawError(`第 ${index + 1} 行的「是否被抽中过」请填写「是」或「否」。`);
      }
      const excludedByExcel = marked === '是';
      const previous = students.get(id);
      if (previous && (previous.name !== name || previous.excludedByExcel !== excludedByExcel)) {
        throw new DrawError(`第 ${index + 1} 行的学号 ${id} 有不同的姓名或抽签状态，请核对名单。`);
      }
      students.set(id, { id, name, excludedByExcel });
    });
    if (!students.size) throw new DrawError('第一个工作表没有可导入的学生名单。');
    return { roster: [...students.values()], roundId: statusColumn >= 0 ? crypto.randomUUID() : null };
  }

  function randomIndex(length) {
    const range = 2 ** 32;
    const limit = range - range % length;
    const sample = new Uint32Array(1);
    do {
      crypto.getRandomValues(sample);
    } while (sample[0] >= limit);
    return sample[0] % length;
  }

  function drawStudents(current, requested) {
    const pool = availableStudents(current);
    if (!pool.length) throw new DrawError('待抽名单已空。');
    const batch = crypto.randomUUID();
    const drawnAt = Date.now();
    const count = Math.min(pool.length, requested);
    const records = [];
    for (let index = 0; index < count; index++) {
      const [student] = pool.splice(randomIndex(pool.length), 1);
      records.push({ id: student.id, name: student.name, key: crypto.randomUUID(), batch, drawnAt, roundId: current.roundId ?? null });
    }
    return { ...current, history: [...current.history, ...records] };
  }

  function updateRecord(current, original, id, name) {
    if (!id || !name) throw new DrawError('请填写学号和姓名。');
    const record = current.history.find(entry => entry.key === original.key);
    if (!record || record.id !== original.id || record.name !== original.name) {
      throw new DrawError('这条记录已在其他页面修改或清除。请关闭窗口后查看最新记录。');
    }
    if (current.history.some(entry => entry.key !== record.key && entry.id === id && (entry.roundId ?? null) === (record.roundId ?? null))) {
      throw new DrawError('该学号已有抽签记录，请核对后再保存。');
    }
    const affectsRoster = !current.roundId || current.roundId === record.roundId;
    const rosterHasOriginal = affectsRoster && current.roster.some(student => student.id === record.id);
    if (id !== record.id && rosterHasOriginal && current.roster.some(student => student.id === id)) {
      throw new DrawError('该学号已属于名单里的另一条记录，请核对后再保存。');
    }
    const rosterId = rosterHasOriginal ? record.id : id;
    const formerIdentities = record.formerIdentities ?? [];
    const corrected = id === record.id ? formerIdentities : [...formerIdentities, { id: record.id, name: record.name }];
    return {
      ...current,
      roster: affectsRoster ? current.roster.map(student => student.id === rosterId ? { ...student, id, name } : student) : current.roster,
      history: current.history.map(entry => entry.key === record.key ? { ...entry, id, name, formerIdentities: corrected } : entry),
    };
  }

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files[0];
    if (!file) return;
    const saved = await perform(async () => {
      const imported = await readRoster(file);
      return accessState(current => ({ ...current, ...imported }));
    });
    fileInput.value = '';
    if (saved) setMessage(status, `已导入 ${state.roster.length} 人。`);
  });

  quantity.addEventListener('change', renderControls);
  drawButton.addEventListener('click', async () => {
    const requested = Number(quantity.value);
    const drawn = await perform(() => accessState(current => drawStudents(current, requested)));
    if (drawn) showProjection(drawn.history.at(-1).batch);
  });

  projectButton.addEventListener('click', () => showProjection(state.history.at(-1)?.batch));
  byId('close-projection').addEventListener('click', () => projection.close());
  fullscreen.hidden = !document.fullscreenEnabled;
  fullscreen.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await byId('projection-content').requestFullscreen();
    } catch {
      fullscreen.hidden = true;
    }
  });
  document.addEventListener('fullscreenchange', () => {
    fullscreen.textContent = document.fullscreenElement ? '退出全屏' : '全屏';
  });
  projection.addEventListener('close', () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  });

  historyRows.addEventListener('click', event => {
    const button = event.target.closest('button[data-record]');
    if (!button || busy) return;
    editing = state.history.find(record => record.key === button.dataset.record);
    if (!editing) return;
    editId.value = editing.id;
    editName.value = editing.name;
    setMessage(editError, '');
    editDialog.showModal();
  });

  cancelButton.addEventListener('click', () => editDialog.close());
  editDialog.addEventListener('cancel', event => {
    if (busy) event.preventDefault();
  });
  byId('record-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!editing || busy) return;
    const id = editId.value.trim();
    const name = editName.value.trim();
    saveButton.disabled = cancelButton.disabled = true;
    const saved = await perform(() => accessState(current => updateRecord(current, editing, id, name)), editError);
    saveButton.disabled = cancelButton.disabled = false;
    if (saved) {
      editDialog.close();
      historyRows.querySelector(`[data-record="${editing.key}"]`)?.focus();
      setMessage(status, '抽签记录已更新。');
    }
  });

  resetButton.addEventListener('click', async () => {
    const warning = state.roundId
      ? '重新开始一轮将清除本浏览器的抽签记录，仍按 Excel 中的「是否被抽中过」决定谁参与抽签。确定继续吗？'
      : '重新开始一轮将清除本浏览器的抽签记录，所有当前名单中的学生都会重新进入待抽名单。确定继续吗？';
    if (!window.confirm(warning)) return;
    if (await perform(() => accessState(current => ({ ...current, history: [] })))) {
      setMessage(status, '已开始新一轮，待抽名单已更新。');
    }
  });

  channel?.addEventListener('message', refresh);
  window.addEventListener('focus', refresh);
  refresh();
})();
