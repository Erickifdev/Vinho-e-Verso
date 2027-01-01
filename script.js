(() => {
  const STORAGE_KEY = 'estudai.v1';
  const USER_MARKER = 'estudai.lastUserId';
  const DEFAULT_FOLDERS = [
    { id: 'poemas', name: 'Poemas', icon: '✎', builtIn: true },
    { id: 'ideias', name: 'Ideias', icon: '✧', builtIn: true },
    { id: 'projetos', name: 'Projetos', icon: '◈', builtIn: true },
    { id: 'anotacoes', name: 'Anotações', icon: '▤', builtIn: true },
    { id: 'arquivos', name: 'Arquivos', icon: '▧', builtIn: true }
  ];
  const KIND_INFO = {
    text: { label: 'Texto', icon: '▤' }, poem: { label: 'Poema', icon: '✎' },
    idea: { label: 'Ideia', icon: '✧' }, project: { label: 'Projeto', icon: '◈' }, book: { label: 'Livro', icon: '▤' }, file: { label: 'Arquivo', icon: '▧' }, folder: { label: 'Pasta de arquivos', icon: '▣' }
  };
  const MAX_FILE_SIZE = 50 * 1024 * 1024;

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const byId = id => document.getElementById(id);
  const uid = () => crypto?.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  function stripPostgresNulls(value) {
    if (typeof value === 'string') return value.replace(/\u0000/g, '');
    if (Array.isArray(value)) return value.map(stripPostgresNulls);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key.replace(/\u0000/g, ''), stripPostgresNulls(item)]));
    }
    return value;
  }
  const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  const supabaseClient = window.supabase?.createClient && window.ESTUDAI_SUPABASE?.url && window.ESTUDAI_SUPABASE?.publishableKey
    ? window.supabase.createClient(window.ESTUDAI_SUPABASE.url, window.ESTUDAI_SUPABASE.publishableKey)
    : null;

  const emptyData = () => ({ folders: DEFAULT_FOLDERS.map(folder => ({ ...folder })), entries: [] });
  let data = normalizeData(readLocalData());
  let currentUser = null;
  let cloudReady = false;
  let loadingUserId = null;
  let cloudSaveTimer = null;
  let authBusy = false;
  let activeFolder = 'all';
  let activeKind = 'all';
  let activeTag = '';
  let activeFileType = '';
  let activeType = '';
  let activeEntryId = null;
  let draftBookChapters = [];
  let activeDraftChapter = 0;
  let activeDraftPage = 0;
  let studioPenEnabled = false;
  let savedBookRange = null;
  let pendingBackup = null;
  let toastTimer;

  function readLocalData() {
    try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null'); }
    catch { return null; }
  }

  function normalizeData(raw) {
    raw = stripPostgresNulls(raw);
    const normalized = emptyData();
    if (raw && Array.isArray(raw.entries)) {
      const extraFolders = Array.isArray(raw.folders) ? raw.folders : [];
      normalized.folders = [
        ...DEFAULT_FOLDERS.map(folder => ({ ...folder, ...(extraFolders.find(item => item.id === folder.id) || {}) })),
        ...extraFolders.filter(folder => folder?.id && !DEFAULT_FOLDERS.some(item => item.id === folder.id)).map(folder => ({ id: String(folder.id), name: String(folder.name || 'Coleção'), icon: String(folder.icon || '▣'), builtIn: false }))
      ];
      normalized.entries = raw.entries.filter(entry => entry && entry.id).map(entry => ({
        id: String(entry.id), title: String(entry.title || 'Sem título'), folderId: normalized.folders.some(folder => folder.id === entry.folderId) ? entry.folderId : 'anotacoes',
        kind: Object.hasOwn(KIND_INFO, entry.kind) ? entry.kind : 'text', text: String(entry.text || ''),
        tags: Array.isArray(entry.tags) ? entry.tags.map(String).slice(0, 20) : [], epigraph: String(entry.epigraph || '').slice(0, 240), epigraphEnd: Boolean(entry.epigraphEnd), chapters: Array.isArray(entry.chapters) ? entry.chapters.map((chapter, index) => ({ id: String(chapter.id || `chapter-${index + 1}`), title: String(chapter.title || `Capítulo ${index + 1}`).slice(0, 120), subtitle: String(chapter.subtitle || '').slice(0, 240), text: String(chapter.text || ''), pages: Array.isArray(chapter.pages) ? chapter.pages.map(page => String(page)).slice(0, 200) : [] })).slice(0, 200) : [], favorite: Boolean(entry.favorite),
        createdAt: entry.createdAt || new Date().toISOString(), updatedAt: entry.updatedAt || entry.createdAt || new Date().toISOString(),
        file: entry.file && typeof entry.file === 'object' ? { path: String(entry.file.path || ''), name: String(entry.file.name || 'arquivo'), size: Number(entry.file.size) || 0, type: String(entry.file.type || 'application/octet-stream') } : null,
        files: Array.isArray(entry.files) ? entry.files.filter(file => file && file.path).map(file => ({ path: String(file.path), name: String(file.name || 'arquivo'), relativePath: String(file.relativePath || file.name || 'arquivo'), size: Number(file.size) || 0, type: String(file.type || 'application/octet-stream') })) : []
      }));
      return normalized;
    }

    // Migrate the earlier study planner into an Anotações collection.
    if (raw && Array.isArray(raw.subjects)) {
      const now = new Date().toISOString();
      normalized.entries = raw.subjects.map(subject => {
        const sections = [];
        if (subject.description) sections.push(subject.description);
        (subject.topics || []).forEach(topic => {
          sections.push(`## ${topic.name}${topic.description ? `\n${topic.description}` : ''}`);
          (topic.questions || []).forEach(question => sections.push(`Pergunta: ${question.prompt}\nResposta: ${question.answer}`));
        });
        return { id: uid(), title: subject.name || 'Matéria antiga', folderId: 'anotacoes', kind: 'text', text: sections.join('\n\n'), tags: ['material antigo'], favorite: false, createdAt: now, updatedAt: now, file: null };
      });
    }
    return normalized;
  }

  const findFolder = id => data.folders.find(folder => folder.id === id);
  const findEntry = id => data.entries.find(entry => entry.id === id);
  const folderCount = id => data.entries.filter(entry => entry.folderId === id).length;

  function persist() {
    try {
      data = stripPostgresNulls(data);
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      scheduleCloudSave();
      return true;
    } catch (error) {
      showToast('Não consegui salvar. Confira o espaço disponível no navegador.');
      return false;
    }
  }

  function scheduleCloudSave() {
    if (!currentUser || !cloudReady || !supabaseClient) return;
    const userId = currentUser.id;
    const snapshot = stripPostgresNulls(JSON.parse(JSON.stringify(data)));
    clearTimeout(cloudSaveTimer);
    cloudSaveTimer = setTimeout(async () => {
      if (!currentUser || currentUser.id !== userId || !cloudReady) return;
      const { error } = await supabaseClient.from('pif_data').upsert({ user_id: userId, data: snapshot, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
      if (error) {
        showToast('Não consegui sincronizar agora. Confira sua conexão.');
        updateStorageStatus('Falha na sincronização');
      } else updateStorageStatus('Salvo na nuvem');
    }, 350);
  }

  function updateStorageStatus(message) { if (byId('storageStatus')) byId('storageStatus').textContent = message; }

  function updateAuthView() {
    const button = byId('authButton');
    if (!button) return;
    if (currentUser) {
      button.textContent = 'Sair';
      byId('userAvatar').textContent = (currentUser.email || 'P').slice(0, 1).toUpperCase();
      byId('userAvatar').title = currentUser.email || 'Conta conectada';
      updateStorageStatus(cloudReady ? 'Sincronizado na nuvem' : 'Conectando à nuvem…');
    } else {
      button.textContent = 'Entrar';
      byId('userAvatar').textContent = 'P';
      byId('userAvatar').title = 'Seu perfil';
      updateStorageStatus('Salvo neste navegador');
    }
  }

  async function handleSignedInUser(user) {
    if (!user || !supabaseClient) { currentUser = null; cloudReady = false; updateAuthView(); return; }
    if (loadingUserId === user.id || (currentUser?.id === user.id && cloudReady)) return;
    loadingUserId = user.id;
    currentUser = user;
    cloudReady = false;
    updateAuthView();

    const previousUserId = localStorage.getItem(USER_MARKER);
    if (previousUserId && previousUserId !== user.id) data = emptyData();
    const localHadEntries = data.entries.length > 0 || (!Array.isArray(readLocalData()?.entries) && Array.isArray(readLocalData()?.subjects));

    const { data: row, error } = await supabaseClient.from('pif_data').select('data').eq('user_id', user.id).maybeSingle();
    if (error) {
      updateStorageStatus('Confira a conexão do banco');
      showToast('Não consegui carregar a biblioteca da nuvem.');
      loadingUserId = null;
      return;
    }

    if (row?.data) {
      const remoteRaw = row.data;
      const remoteData = normalizeData(remoteRaw);
      const needsMigration = !Array.isArray(remoteRaw.entries);
      let uploadedLocal = false;
      const localDiffersFromCloud = JSON.stringify(data) !== JSON.stringify(remoteData);
      if (localHadEntries && localDiffersFromCloud) {
        const useLocal = window.confirm('A cópia deste aparelho tem conteúdo diferente da nuvem. OK mantém e envia a cópia deste aparelho (incluindo alterações ainda não sincronizadas); Cancelar carrega a versão da nuvem.');
        if (useLocal) {
          data = stripPostgresNulls(data);
          const { error: uploadError } = await supabaseClient.from('pif_data').upsert({ user_id: user.id, data, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
          if (uploadError) { showToast('Não consegui enviar o conteúdo local para a nuvem.'); loadingUserId = null; return; }
          uploadedLocal = true;
        } else data = remoteData;
      } else data = remoteData;
      if (needsMigration && !uploadedLocal) {
        const { error: migrationError } = await supabaseClient.from('pif_data').upsert({ user_id: user.id, data, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
        if (migrationError) { showToast('Não consegui atualizar seus dados antigos no banco.'); loadingUserId = null; return; }
      }
    } else {
      const { error: uploadError } = await supabaseClient.from('pif_data').upsert({ user_id: user.id, data, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
      if (uploadError) { showToast('Não consegui preparar sua biblioteca na nuvem.'); loadingUserId = null; return; }
    }

    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    localStorage.setItem(USER_MARKER, user.id);
    cloudReady = true;
    loadingUserId = null;
    render(); updateAuthView();
    showToast('Sua biblioteca foi carregada.');
  }

  function initializeAuth() {
    if (!supabaseClient) { updateAuthView(); return; }
    supabaseClient.auth.onAuthStateChange((_event, authSession) => { if (authSession?.user) setTimeout(() => handleSignedInUser(authSession.user), 0); });
    supabaseClient.auth.getSession().then(({ data: result }) => result.session?.user ? handleSignedInUser(result.session.user) : updateAuthView()).catch(() => updateAuthView());
  }

  function openAuthModal() {
    if (!supabaseClient) { showToast('A conexão com a nuvem ainda não está configurada.'); return; }
    byId('authForm').reset();
    byId('authDescription').textContent = 'Entre ou crie uma conta para sincronizar sua biblioteca.';
    byId('createAccount').hidden = false;
    openModal(byId('authModal'));
  }

  async function signIn() {
    if (authBusy) return;
    const email = byId('authEmail').value.trim(), password = byId('authPassword').value;
    if (!byId('authEmail').reportValidity() || !password) return;
    authBusy = true;
    const { error } = await supabaseClient.auth.signInWithPassword({ email, password });
    authBusy = false;
    if (error) { showToast('Não consegui entrar. Confira o e-mail e a senha.'); return; }
    closeModals();
  }

  async function createAccount() {
    if (authBusy) return;
    const email = byId('authEmail').value.trim(), password = byId('authPassword').value;
    if (!byId('authEmail').reportValidity() || password.length < 6) {
      if (password.length < 6) { byId('authPassword').setCustomValidity('Use pelo menos 6 caracteres.'); byId('authPassword').reportValidity(); byId('authPassword').setCustomValidity(''); }
      return;
    }
    authBusy = true;
    const redirectTo = `${window.location.origin}${window.location.pathname}`;
    const { data: result, error } = await supabaseClient.auth.signUp({ email, password, options: { emailRedirectTo: redirectTo } });
    authBusy = false;
    if (error) { showToast('Não consegui criar a conta. Confira o e-mail e tente novamente.'); return; }
    if (result.session) closeModals();
    else { byId('authDescription').textContent = 'Conta criada! Confirme pelo link enviado ao seu e-mail e depois entre.'; byId('createAccount').hidden = true; showToast('Confira seu e-mail para confirmar a conta.'); }
  }

  async function signOut() {
    if (!currentUser || !supabaseClient) return;
    const { error } = await supabaseClient.auth.signOut();
    if (error) { showToast('Não consegui sair da conta. Tente novamente.'); return; }
    currentUser = null; cloudReady = false; activeEntryId = null; data = emptyData();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    activeFolder = 'all'; render(); updateAuthView(); showToast('Você saiu. Sua biblioteca continua na nuvem.');
  }

  function exportBackup() {
    const backup = { format: 'pif-vault-backup', version: 2, exportedAt: new Date().toISOString(), data };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob), link = document.createElement('a');
    link.href = url; link.download = `pif-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link); link.click(); link.remove(); URL.revokeObjectURL(url);
    showToast('Backup da sua biblioteca baixado.');
  }

  function mergeData(current, incoming) {
    const folders = [...current.folders];
    incoming.folders.forEach(folder => { const at = folders.findIndex(item => item.id === folder.id); if (at >= 0) folders[at] = folder; else folders.push(folder); });
    const entries = [...current.entries];
    incoming.entries.forEach(entry => { const at = entries.findIndex(item => item.id === entry.id); if (at >= 0) entries[at] = entry; else entries.push(entry); });
    return { folders, entries };
  }

  async function importBackup(file) {
    if (!file) return;
    try {
      const backup = JSON.parse(await file.text());
      const source = ['pif-vault-backup', 'pif-backup', 'estudai-backup'].includes(backup?.format) ? backup.data : backup;
      if (!source || (!Array.isArray(source.entries) && !Array.isArray(source.subjects))) throw new Error('invalid-backup');
      const restored = normalizeData(source);
      if (data.entries.length) { pendingBackup = restored; openModal(byId('backupChoiceModal')); }
      else applyBackup(restored, true);
    } catch (error) { showToast('Não consegui abrir esse backup do Vinho & Verso.'); }
    finally { byId('backupFile').value = ''; }
  }

  function applyBackup(restored, replace) {
    data = replace ? restored : mergeData(data, restored);
    if (!persist()) return;
    closeModals(); render();
    showToast(`${restored.entries.length} ${restored.entries.length === 1 ? 'item importado' : 'itens importados'} do backup.`);
    pendingBackup = null;
  }

  function render() {
    renderCounts(); renderCustomFolders(); renderHeader(); renderEntries();
  }

  function renderCounts() {
    byId('countAll').textContent = data.entries.length;
    byId('countPoemas').textContent = folderCount('poemas');
    byId('countBooks').textContent = data.entries.filter(entry => entry.kind === 'book').length;
    byId('countIdeias').textContent = folderCount('ideias');
    byId('countProjetos').textContent = folderCount('projetos');
    byId('countAnotacoes').textContent = folderCount('anotacoes');
    byId('countArquivos').textContent = folderCount('arquivos');
    byId('countFavorites').textContent = data.entries.filter(entry => entry.favorite).length;
    byId('statItems').textContent = data.entries.length;
    const dayKey = value => { const d = new Date(value); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; };
    const days = new Set(data.entries.map(entry => dayKey(entry.createdAt)));
    byId('statFolders').textContent = data.entries.filter(entry => new Date(entry.createdAt).getTime() >= Date.now() - 7 * 864e5).length;
    let streak = 0; const cursor = new Date();
    if (!days.has(dayKey(cursor))) cursor.setDate(cursor.getDate() - 1);
    while (days.has(dayKey(cursor))) { streak += 1; cursor.setDate(cursor.getDate() - 1); }
    byId('statStreak').textContent = streak ? `Sequência de ${streak} ${streak === 1 ? 'dia' : 'dias'} guardando algo` : 'Guarde algo hoje para começar uma sequência';
    byId('statFavorites').textContent = data.entries.filter(entry => entry.favorite).length;
    byId('poemTotal').textContent = folderCount('poemas');
  }

  function renderCustomFolders() {
    const custom = data.folders.filter(folder => !folder.builtIn);
    byId('customFolders').innerHTML = custom.length ? custom.map(folder => `<div class="custom-folder-wrap"><button class="custom-folder ${activeFolder === folder.id ? 'active' : ''}" data-folder="${escapeHTML(folder.id)}"><span>${escapeHTML(folder.icon || '▣')}</span><span>${escapeHTML(folder.name)}</span><span class="folder-count">${folderCount(folder.id)}</span></button><button class="custom-folder-edit" data-rename-folder="${escapeHTML(folder.id)}" aria-label="Renomear coleção ${escapeHTML(folder.name)}" title="Renomear coleção">Editar</button><button class="custom-folder-delete" data-delete-folder="${escapeHTML(folder.id)}" aria-label="Apagar coleção ${escapeHTML(folder.name)}" title="Apagar coleção">×</button></div>`).join('') : '<div class="folder-empty">Crie uma coleção com o botão Nova</div>';
    $$('[data-folder]', byId('customFolders')).forEach(button => button.addEventListener('click', () => selectFolder(button.dataset.folder)));
    $$('[data-delete-folder]', byId('customFolders')).forEach(button => button.addEventListener('click', event => { event.stopPropagation(); deleteFolder(button.dataset.deleteFolder); }));
    $$('[data-rename-folder]', byId('customFolders')).forEach(button => button.addEventListener('click', event => { event.stopPropagation(); openFolderModal(findFolder(button.dataset.renameFolder)); }));
  }

  function renderHeader() {
    const folder = findFolder(activeFolder);
    const title = activeFolder === 'all' ? 'Tudo' : activeFolder === 'favorites' ? 'Favoritos' : activeFolder === 'books' ? 'Livros' : folder?.name || 'Tudo';
    const descriptions = {
      all: `${greeting()}. Um arquivo pessoal para seus poemas, textos, ideias e projetos.`,
      poemas: 'Seus versos, rascunhos e poemas completos.', ideias: 'Pensamentos soltos que merecem ser guardados.',
      projetos: 'Planos, trabalhos e coisas que você está criando.', anotacoes: 'Textos e notas que você quer encontrar depois.',
      arquivos: 'Seus arquivos pessoais, organizados em um só lugar.', books: 'Todos os seus livros, com capítulos e páginas, reunidos aqui.', favorites: 'Acesso rápido às coisas que você mais gosta.'
    };
    byId('currentCrumb').textContent = title;
    const poemsView = activeFolder === 'poemas';
    const categoryData = {
      anotacoes: { symbol: '▤', eyebrow: 'CADERNO PESSOAL', heading: 'Textos para guardar e revisitar.', description: 'Rascunhos, pensamentos e escritos completos, reunidos num caderno só seu.', button: 'Escrever texto', count: 'text' },
      ideias: { symbol: '✧', eyebrow: 'MURAL DE IDEIAS', heading: 'Toda ideia pode virar algo.', description: 'Reúna inspirações, frases soltas e projetos que ainda estão começando.', button: 'Anotar ideia', count: 'idea' },
      projetos: { symbol: '◈', eyebrow: 'SUA OFICINA', heading: 'Criações em andamento.', description: 'Organize planos, referências e materiais dos seus projetos em um só lugar.', button: 'Criar projeto', count: 'project' },
      arquivos: { symbol: '▧', eyebrow: 'ARQUIVO PESSOAL', heading: 'Seus arquivos, sempre à mão.', description: 'Use “Arquivo” para um PDF ou imagem e “Pasta” para vários arquivos juntos. Filtre por tipo logo abaixo.', button: 'Enviar arquivo', count: 'file' },
      books: { symbol: '▤', eyebrow: 'SUA BIBLIOTECA DE LIVROS', heading: 'Histórias, capítulo por capítulo.', description: 'Encontre todos os seus livros, mesmo que estejam guardados em coleções diferentes.', button: 'Criar livro', count: 'book' }
    };
    const customData = folder && !folder.builtIn ? { symbol: folder.icon || '▣', eyebrow: 'SUA COLEÇÃO', heading: folder.name, description: typeSummary(folder.id), button: 'Adicionar item', count: 'all' } : null;
    const showcase = categoryData[activeFolder] || customData;
    const showCategory = !poemsView && Boolean(showcase);
    byId('libraryView').classList.toggle('poems-view', poemsView);
    byId('libraryView').classList.toggle('collection-view', showCategory);
    byId('libraryView').dataset.section = activeFolder;
    byId('poemIntro').hidden = !poemsView;
    byId('categoryShowcase').hidden = !showCategory;
    if (showcase) {
      byId('showcaseSymbol').textContent = showcase.symbol;
      byId('showcaseEyebrow').textContent = showcase.eyebrow;
      byId('showcaseHeading').textContent = showcase.heading;
      byId('showcaseDescription').textContent = showcase.description;
      byId('showcaseButtonLabel').textContent = showcase.button;
      const count = showcase.count === 'all' ? folderCount(activeFolder) : data.entries.filter(entry => (entry.kind === showcase.count || (showcase.count === 'file' && entry.kind === 'folder')) && (activeFolder === 'all' || activeFolder === 'books' || entry.folderId === activeFolder)).length;
      byId('showcaseCount').textContent = count;
      byId('showcaseCountLabel').textContent = count === 1 ? (showcase.count === 'file' ? 'item salvo' : 'item guardado') : (showcase.count === 'file' ? 'itens salvos' : 'itens guardados');
    }
    byId('statsGrid').hidden = poemsView || showCategory;
    byId('quickActions').hidden = activeFolder !== 'all';
    byId('filterRow').hidden = poemsView;
    $$('.content-tab').forEach(button => {
      const selected = button.dataset.viewfolder === activeFolder;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-current', selected ? 'page' : 'false');
    });
    const sectionEyebrows = {
      all: 'ARQUIVO PESSOAL', poemas: 'POEMAS', books: 'LIVROS', anotacoes: 'TEXTOS', ideias: 'IDEIAS', projetos: 'PROJETOS', arquivos: 'ARQUIVOS', favorites: 'FAVORITOS'
    };
    byId('welcomeEyebrow').textContent = sectionEyebrows[activeFolder] || 'COLEÇÃO PESSOAL';
    byId('welcomeEyebrow').hidden = activeFolder !== 'all';
    byId('pageTitle').innerHTML = `${escapeHTML(title === 'Tudo' ? 'Palavras que ficam' : title)}<span class="title-dot">.</span>`;
    byId('pageDescription').textContent = descriptions[activeFolder] || `Tudo que você guardou em ${title}.`;
    byId('sectionEyebrow').textContent = activeFolder === 'all' ? 'SUA BIBLIOTECA' : 'COLEÇÃO';
    byId('sectionTitle').textContent = activeFolder === 'all' ? 'Adicionados recentemente' : activeFolder === 'favorites' ? 'Seus destaques' : activeFolder === 'books' ? 'Sua estante' : `Dentro de ${title}`;
    $$('.nav-link').forEach(button => button.classList.toggle('active', button.dataset.folder === activeFolder));
  }

  function kindText(entry) { return KIND_INFO[entry.kind]?.label || 'Anotação'; }
  function entryDate(entry) {
    try { return new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(entry.updatedAt)); }
    catch { return ''; }
  }

  function filteredEntries() {
    const query = byId('searchInput').value.trim().toLocaleLowerCase('pt-BR');
    const sort = byId('sortSelect').value;
    const categoryKind = { poemas: 'poem', books: 'book', anotacoes: 'text', ideias: 'idea', projetos: 'project', arquivos: 'file' }[activeFolder];
    let entries = data.entries.filter(entry => {
      const inFolder = activeFolder === 'all' || (activeFolder === 'favorites' ? entry.favorite : activeFolder === 'books' ? entry.kind === 'book' : entry.folderId === activeFolder);
      const inCategory = !categoryKind || entry.kind === categoryKind || (activeFolder === 'arquivos' && entry.kind === 'folder');
      const inKind = activeKind === 'all' || (activeKind === 'file' ? entry.kind === 'file' || entry.kind === 'folder' : entry.kind !== 'file' && entry.kind !== 'folder');
      const folderNames = (entry.files || []).map(file => `${file.name} ${file.relativePath}`).join(' ');
      const chaptersText = (entry.chapters || []).map(chapter => `${chapter.title} ${chapter.text}`).join(' ');
      const haystack = `${entry.title} ${entry.text} ${chaptersText} ${entry.tags.join(' ')} ${entry.file?.name || ''} ${folderNames}`.toLocaleLowerCase('pt-BR');
      return inFolder && inCategory && inKind && (!activeTag || entry.tags.includes(activeTag)) && (!activeFileType || fileCategory(entry) === activeFileType) && (!activeType || (activeType === 'file' ? entry.kind === 'file' || entry.kind === 'folder' : entry.kind === activeType)) && (!query || haystack.includes(query));
    });
    entries.sort((a, b) => sort === 'oldest' ? new Date(a.createdAt) - new Date(b.createdAt) : sort === 'az' ? a.title.localeCompare(b.title, 'pt-BR') : new Date(b.updatedAt) - new Date(a.updatedAt));
    return entries;
  }

  function renderEntries() {
    const entries = filteredEntries();
    const grid = byId('entryGrid');
    const query = byId('searchInput').value.trim();
    byId('quickActions').hidden = activeFolder !== 'all' || Boolean(query);
    renderTypeRow(); renderFileTypes(); renderTagRow(); renderResume();
    if (!entries.length) {
      const emptyCopy = {
        poemas: ['Seus versos começam aqui.', 'Escreva um poema ou importe um arquivo .txt ou .md.', 'Escrever poema', '✎'],
        anotacoes: ['Seu caderno está em branco.', 'Guarde um texto ou uma anotação para encontrar depois.', 'Escrever texto', '▤'],
        ideias: ['Uma ideia pode começar agora.', 'Anote uma inspiração antes que ela escape.', 'Anotar ideia', '✧'],
        projetos: ['Sua próxima criação começa aqui.', 'Organize planos, referências e materiais do projeto.', 'Criar projeto', '◈'],
        arquivos: ['Seu arquivo pessoal está vazio.', 'Envie um PDF, documento ou pasta de trabalho.', 'Enviar arquivo', '▧'],
        books: ['Sua estante de livros está vazia.', 'Crie seu primeiro livro para começar a organizar capítulos e páginas.', 'Criar livro', '▤']
      }[activeFolder];
      const header = query ? 'Nada encontrado por aqui.' : activeFolder === 'favorites' ? 'Seus favoritos aparecem aqui.' : emptyCopy?.[0] || (findFolder(activeFolder) ? `A coleção ${findFolder(activeFolder).name} está vazia.` : 'Seu espaço está esperando por você.');
      const copy = query ? 'Tente buscar por outro nome, conteúdo ou etiqueta.' : activeFolder === 'favorites' ? 'Toque no coração de um item para guardá-lo aqui.' : emptyCopy?.[1] || 'Guarde algo aqui para manter tudo organizado.';
      const action = emptyCopy?.[2] || 'Guardar algo';
      const icon = query ? '⌕' : activeFolder === 'favorites' ? '♡' : emptyCopy?.[3] || '✦';
      grid.innerHTML = `<div class="empty-state"><span class="empty-state-icon">${icon}</span><h3>${header}</h3><p>${copy}</p>${!query && activeFolder !== 'favorites' ? `<button class="primary-button" id="emptyAdd">＋ ${action}</button>` : ''}</div>`;
      $('#emptyAdd', grid)?.addEventListener('click', () => openEntryModal(null, activeFolder === 'books' ? 'book' : null));
      return;
    }
    grid.innerHTML = entries.map(entry => {
      const folder = findFolder(entry.folderId);
      const info = KIND_INFO[entry.kind] || KIND_INFO.text;
      const excerpt = entry.kind === 'file' ? `<div class="entry-file-line"><span class="file-type">${fileBadge(entry)}</span><span>${escapeHTML(entry.file?.name || 'Arquivo anexado')} · ${formatSize(entry.file?.size || 0)}</span></div>` : entry.kind === 'folder' ? `<div class="entry-file-line"><span class="file-type">${fileBadge(entry)}</span><span>${entry.files.length} arquivos · ${escapeHTML(entry.files[0]?.relativePath || 'Pasta de trabalho')}</span></div>` : entry.kind === 'book' ? `<p class="entry-excerpt book-excerpt">${(entry.chapters?.length || 0)} ${entry.chapters?.length === 1 ? 'capítulo' : 'capítulos'}${entry.chapters?.length ? ` · ${escapeHTML(entry.chapters[0].title)}` : ' · ainda sem capítulos'}</p>` : `<p class="entry-excerpt">${escapeHTML(entry.text || 'Sem conteúdo ainda.')}</p>`;
      const tags = entry.tags.length ? `<div class="entry-tags">${entry.tags.slice(0, 3).map(tag => `<span class="tag">${escapeHTML(tag)}</span>`).join('')}</div>` : '';
      const cardClass = { poem: 'poem-card', text: 'text-card', idea: 'idea-card', project: 'project-card', book: 'book-card', file: 'file-card', folder: 'file-card folder-card' }[entry.kind] || 'text-card';
      return `<article class="entry-card ${cardClass}" data-open-entry="${escapeHTML(entry.id)}" tabindex="0"><div class="entry-card-top"><div class="entry-type" data-kind="${escapeHTML(entry.kind)}"><span class="entry-type-icon">${info.icon}</span>${info.label}${Date.now() - new Date(entry.createdAt).getTime() < 864e5 ? '<span class="new-badge">Novo</span>' : ''}</div><button class="favorite-button ${entry.favorite ? 'active' : ''}" data-favorite="${escapeHTML(entry.id)}" aria-label="${entry.favorite ? 'Remover dos favoritos' : 'Adicionar aos favoritos'}" title="Favorito">${entry.favorite ? '♥' : '♡'}</button></div><h3>${escapeHTML(entry.title)}</h3>${entry.epigraph && !entry.epigraphEnd ? `<p class="entry-epigraph">${escapeHTML(entry.epigraph)}</p>` : ''}${excerpt}${tags}<div class="entry-card-foot"><span class="entry-folder-label">em ${escapeHTML(folder?.name || 'Anotações')}</span><span>${entryDate(entry)}</span></div></article>`;
    }).join('');
    $$('[data-open-entry]', grid).forEach(card => {
      card.addEventListener('click', event => { if (!event.target.closest('[data-favorite]')) openEntry(card.dataset.openEntry); });
      card.addEventListener('keydown', event => { if (event.target === card && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); openEntry(card.dataset.openEntry); } });
    });
    $$('[data-favorite]', grid).forEach(button => button.addEventListener('click', event => { event.stopPropagation(); toggleFavorite(button.dataset.favorite); }));
  }

  function selectFolder(folderId) {
    activeFolder = folderId; activeTag = ''; activeFileType = ''; activeType = ''; closeSidebar();
    byId('entryGrid').classList.add('animate'); setTimeout(() => byId('entryGrid').classList.remove('animate'), 900);
    activeKind = 'all';
    $$('.filter-chip').forEach(button => button.classList.toggle('active', button.dataset.kind === 'all'));
    renderCustomFolders(); renderHeader(); renderEntries();
  }

  $$('.content-tab').forEach(button => button.addEventListener('click', () => selectFolder(button.dataset.viewfolder)));
  byId('newPoem').addEventListener('click', () => openEntryModal());
  byId('newCategoryEntry').addEventListener('click', () => openEntryModal(null, activeFolder === 'books' ? 'book' : null));
  document.addEventListener('contextmenu', event => {
    if (event.target.closest('.entry-card, .nav-link, .custom-folder, .content-tab')) event.preventDefault();
  });

  function openModal(dialog) { if (!dialog.open) dialog.showModal(); }
  function closeModals() { $$('dialog[open]').forEach(dialog => dialog.close()); }
  function showToast(message) {
    const toast = byId('toast'); toast.textContent = message; toast.classList.add('visible');
    try { if (!toast.matches(':popover-open')) toast.showPopover(); } catch {}
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { toast.classList.remove('visible'); setTimeout(() => { try { if (!toast.classList.contains('visible')) toast.hidePopover(); } catch {} }, 260); }, 2700);
  }

  function fillFolderOptions(selectedId) {
    byId('entryFolder').innerHTML = data.folders.map(folder => `<option value="${escapeHTML(folder.id)}" ${folder.id === selectedId ? 'selected' : ''}>${escapeHTML(folder.name)}</option>`).join('');
  }

  function openEntryModal(entry = null, preferredKind = null) {
    byId('entryForm').reset();
    byId('entryId').value = entry?.id || '';
    if (entry) activeEntryId = entry.id;
    byId('deleteEntry').hidden = !entry;
    byId('entryModalTitle').innerHTML = entry ? 'Editar item<span class="title-dot">.</span>' : 'Um espaço para isso<span class="title-dot">.</span>';
    byId('entryTitle').value = entry?.title || '';
    byId('entryTags').value = entry?.tags?.join(', ') || '';
    byId('entryContent').value = entry?.text || '';
    byId('entryEpigraph').value = entry?.epigraph || ''; byId('entryEpigraphPos').value = entry?.epigraphEnd ? 'end' : 'top';
    byId('textImportFile').value = '';
    const suggestedKind = activeFolder === 'poemas' ? 'poem' : activeFolder === 'books' ? 'book' : activeFolder === 'ideias' ? 'idea' : activeFolder === 'projetos' ? 'project' : activeFolder === 'arquivos' ? 'file' : 'text';
    const kind = entry?.kind || preferredKind || suggestedKind;
    const kindFolder = { poem: 'poemas', book: 'anotacoes', idea: 'ideias', project: 'projetos', file: 'arquivos', folder: 'arquivos' }[kind];
    byId('entryKind').value = kind;
    fillFolderOptions(entry?.folderId || (kindFolder && findFolder(kindFolder) ? kindFolder : findFolder(activeFolder) ? activeFolder : 'anotacoes'));
    byId('entryFile').value = '';
    byId('entryFolderFiles').value = '';
    updateKindFields(Boolean((entry?.kind === 'file' && entry.file) || (entry?.kind === 'folder' && entry.files?.length)));
    draftBookChapters = entry?.kind === 'book' && entry.chapters?.length ? entry.chapters.map(chapter => ({ ...chapter, pages: Array.isArray(chapter.pages) && chapter.pages.length ? chapter.pages.map(sanitizeBookHTML) : [legacyTextToBookHTML(chapter.text || '')] })) : [{ id: uid(), title: 'Capítulo 1', subtitle: '', text: '', pages: ['<p><br></p>'] }];
    activeDraftChapter = 0; activeDraftPage = 0;
    updateBookWriterSummary();
    if (entry?.file) byId('fileHelp').textContent = `Anexado: ${entry.file.name}. Selecione outro para substituir.`;
    if (entry?.files?.length) byId('fileHelp').textContent = `Pasta atual com ${entry.files.length} arquivos. Selecione outra pasta para substituir.`;
    updateEditorCount(); openModal(byId('entryModal')); setTimeout(() => byId('entryTitle').focus(), 40);
  }

  function updateKindFields(hasExistingFile = false) {
    const kind = byId('entryKind').value;
    const isFile = kind === 'file';
    const isFolder = kind === 'folder';
    const isBook = kind === 'book';
    const isPoem = byId('entryKind').value === 'poem';
    byId('textContentField').hidden = isFile || isFolder || isBook;
    byId('bookContentField').hidden = !isBook;
    byId('fileContentField').hidden = !isFile && !isFolder;
    byId('singleFileField').hidden = !isFile;
    byId('folderFilesField').hidden = !isFolder;
    byId('poemGuidance').hidden = !isPoem;
    byId('fileAuthNote').hidden = !(isFile || isFolder) || Boolean(currentUser);
    byId('contentLabel').textContent = isPoem ? 'Seu poema' : byId('entryKind').value === 'text' ? 'Seu texto' : 'Seu conteúdo';
    byId('entryContent').placeholder = isPoem
      ? 'Escreva seus versos aqui…\n\nSepare as estrofes com uma linha em branco.'
      : byId('entryKind').value === 'text' ? 'Escreva ou cole seu texto aqui…' : 'Escreva ou cole seu conteúdo aqui…';
    byId('entryContent').classList.toggle('poem-editor', isPoem);
    byId('entryFile').required = isFile && !hasExistingFile;
    byId('entryFolderFiles').required = isFolder && !hasExistingFile;
    if (isFile && !hasExistingFile) byId('fileHelp').textContent = 'Arquivos ficam privados na sua conta. Limite: 50 MB por arquivo.';
    if (!isFile) byId('entryFile').required = false;
    if (!isFolder) byId('entryFolderFiles').required = false;
  }

  function updateBookWriterSummary() {
    const count = draftBookChapters.length;
    if (byId('bookWriterSummary')) byId('bookWriterSummary').textContent = `${count} ${count === 1 ? 'capítulo' : 'capítulos'} no livro`;
  }
  function sanitizeBookHTML(value) {
    const source = new DOMParser().parseFromString(String(value || ''), 'text/html');
    const allowed = new Set(['P', 'DIV', 'BR', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'H2', 'H3', 'BLOCKQUOTE', 'UL', 'OL', 'LI', 'SPAN']);
    const cleanChildren = (input, output) => [...input.childNodes].forEach(node => {
      if (node.nodeType === Node.TEXT_NODE) { output.append(document.createTextNode(node.nodeValue || '')); return; }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (!allowed.has(node.tagName)) { cleanChildren(node, output); return; }
      const clean = document.createElement(node.tagName.toLowerCase());
      const alignment = node.getAttribute('data-align') || node.style.textAlign;
      if (['left', 'center', 'right', 'justify'].includes(alignment)) clean.dataset.align = alignment;
      cleanChildren(node, clean); output.append(clean);
    });
    const result = document.createElement('div'); cleanChildren(source.body, result);
    return result.innerHTML.trim() || '<p><br></p>';
  }
  function legacyTextToBookHTML(text) {
    const paragraphs = String(text || '').replace(/\r/g, '').split(/\n\s*\n/).map(part => part.trim()).filter(Boolean);
    return paragraphs.map(part => `<p>${escapeHTML(part).replace(/\n/g, '<br>')}</p>`).join('') || '<p><br></p>';
  }
  function bookHTMLToText(html) {
    const box = document.createElement('div'); box.innerHTML = sanitizeBookHTML(html);
    const blocks = new Set(['P', 'DIV', 'H2', 'H3', 'BLOCKQUOTE', 'UL', 'OL', 'LI']);
    const collect = node => node.nodeType === Node.TEXT_NODE ? node.nodeValue || '' : `${blocks.has(node.tagName) ? '\n' : ''}${node.tagName === 'BR' ? '\n' : [...node.childNodes].map(collect).join('')}${blocks.has(node.tagName) ? '\n' : ''}`;
    return collect(box).replace(/\u00a0/g, ' ').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  function saveStudioPage() { saveAllStudioPages(); }
  function saveAllStudioPages() {
    const chapter = draftBookChapters[activeDraftChapter], container = byId('bookPagesContainer');
    if (!chapter || !container) return;
    const editors = [...container.querySelectorAll('.book-page-editor')];
    if (editors.length) chapter.pages = editors.map(editor => sanitizeBookHTML(editor.innerHTML));
    if (!chapter.pages?.length) chapter.pages = ['<p><br></p>'];
  }
  function renderStudioPages(focusIndex = activeDraftPage) {
    const chapter = draftBookChapters[activeDraftChapter], container = byId('bookPagesContainer');
    if (!chapter || !container) return;
    chapter.pages = Array.isArray(chapter.pages) && chapter.pages.length ? chapter.pages : ['<p><br></p>'];
    activeDraftPage = Math.max(0, Math.min(focusIndex, chapter.pages.length - 1));
    container.innerHTML = chapter.pages.map((html, index) => `<article class="book-page-paper" data-page-card="${index}"><div class="book-page-editor${studioPenEnabled ? ' ink-script' : ''}" ${index === activeDraftPage ? 'id="studioChapterText"' : ''} contenteditable="true" role="textbox" aria-multiline="true" aria-label="Página ${index + 1} do capítulo" data-page-index="${index}" data-placeholder="Escreva o capítulo aqui…">${sanitizeBookHTML(html)}</div><span class="book-page-number">${index + 1}</span></article>`).join('');
    byId('studioPagePosition').textContent = `${chapter.pages.length} ${chapter.pages.length === 1 ? 'página' : 'páginas'}`;
    byId('studioRemovePage').disabled = false;
    updateStudioWordCount();
  }
  function paginateStudioPages(fromIndex) {
    const chapter = draftBookChapters[activeDraftChapter], container = byId('bookPagesContainer');
    if (!chapter || !container) return;
    let index = fromIndex, changed = false, guard = 0;
    while (index < container.children.length && guard++ < 30) {
      const editor = container.children[index]?.querySelector('.book-page-editor');
      if (!editor || editor.scrollHeight <= editor.clientHeight + 2) { index++; continue; }
      let next = container.children[index + 1]?.querySelector('.book-page-editor');
      if (!next) {
        const pageNumber = container.children.length + 1;
        const card = document.createElement('article'); card.className = 'book-page-paper';
        card.innerHTML = `<div class="book-page-editor${studioPenEnabled ? ' ink-script' : ''}" contenteditable="true" role="textbox" aria-multiline="true" aria-label="Página ${pageNumber} do capítulo" data-page-index="${pageNumber - 1}" data-placeholder="Escreva o capítulo aqui…"><p><br></p></div><span class="book-page-number">${pageNumber}</span>`;
        container.append(card); chapter.pages.splice(index + 1, 0, '<p><br></p>'); next = card.querySelector('.book-page-editor');
        container.querySelectorAll('.book-page-paper').forEach((item, pageIndex) => { item.dataset.pageCard = String(pageIndex); item.querySelector('.book-page-number').textContent = String(pageIndex + 1); const field = item.querySelector('.book-page-editor'); field.dataset.pageIndex = String(pageIndex); field.setAttribute('aria-label', `Página ${pageIndex + 1} do capítulo`); });
      }
      const block = editor.lastElementChild;
      if (!block || editor.childElementCount <= 1) break;
      next.insertBefore(block, next.firstChild);
      changed = true;
      if (next.scrollHeight > next.clientHeight + 2) index++;
    }
    if (changed) { saveAllStudioPages(); byId('studioPagePosition').textContent = `${chapter.pages.length} ${chapter.pages.length === 1 ? 'página' : 'páginas'}`; }
  }
  function restoreBookSelection() {
    const editor = byId('studioChapterText'), selection = window.getSelection();
    if (!savedBookRange || !editor) return;
    if (editor.contains(savedBookRange.startContainer) && editor.contains(savedBookRange.endContainer)) {
      selection.removeAllRanges(); selection.addRange(savedBookRange);
    }
  }
  function loadStudioPage(index) {
    saveAllStudioPages(); renderStudioPages(index);
    const editor = byId('studioChapterText');
    editor?.closest('.book-page-paper')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    editor?.focus();
  }
  function readBookChapters() {
    return draftBookChapters.map((chapter, index) => {
      saveAllStudioPages();
      const pages = (Array.isArray(chapter.pages) && chapter.pages.length ? chapter.pages : [legacyTextToBookHTML(chapter.text || '')]).map(sanitizeBookHTML);
      return { id: chapter.id || uid(), title: chapter.title.trim() || `Capítulo ${index + 1}`, subtitle: (chapter.subtitle || '').trim(), pages, text: pages.map(bookHTMLToText).filter(Boolean).join('\n\n') };
    });
  }
  function saveStudioChapter() {
    if (!draftBookChapters.length) return;
    saveAllStudioPages();
    draftBookChapters[activeDraftChapter].title = byId('studioChapterTitle').value;
    draftBookChapters[activeDraftChapter].subtitle = byId('studioChapterSubtitle').value;
    draftBookChapters[activeDraftChapter].text = draftBookChapters[activeDraftChapter].pages.map(bookHTMLToText).filter(Boolean).join('\n\n');
  }
  function renderStudioChapters() {
    if (!draftBookChapters.length) draftBookChapters = [{ id: uid(), title: 'Capítulo 1', subtitle: '', text: '', pages: ['<p><br></p>'] }];
    activeDraftChapter = Math.max(0, Math.min(activeDraftChapter, draftBookChapters.length - 1));
    byId('studioChapterList').innerHTML = draftBookChapters.map((chapter, index) => `<button type="button" class="studio-chapter ${index === activeDraftChapter ? 'active' : ''}" data-studio-chapter="${index}"><span>${String(index + 1).padStart(2, '0')}</span><strong>${escapeHTML(chapter.title.trim() || `Capítulo ${index + 1}`)}</strong></button>`).join('');
    $$('[data-studio-chapter]', byId('studioChapterList')).forEach(button => button.addEventListener('click', () => { saveStudioChapter(); activeDraftChapter = Number(button.dataset.studioChapter); renderStudioChapters(); }));
    const current = draftBookChapters[activeDraftChapter];
    byId('studioChapterTitle').value = current.title;
    byId('studioChapterSubtitle').value = current.subtitle || '';
    current.pages = Array.isArray(current.pages) && current.pages.length ? current.pages.map(sanitizeBookHTML) : [legacyTextToBookHTML(current.text || '')];
    byId('studioPenToggle').setAttribute('aria-pressed', String(studioPenEnabled));
    byId('studioChapterPosition').textContent = `Capítulo ${activeDraftChapter + 1} de ${draftBookChapters.length}`;
    byId('studioRemoveChapter').disabled = draftBookChapters.length <= 1;
    activeDraftPage = 0; renderStudioPages(activeDraftPage);
  }
  function updateStudioWordCount() {
    const chapter = draftBookChapters[activeDraftChapter];
    const value = (chapter?.pages || [byId('studioChapterText').innerHTML]).map(bookHTMLToText).join(' ').trim();
    const words = value ? value.split(/\s+/).length : 0;
    byId('studioWordCount').textContent = `${words} ${words === 1 ? 'palavra' : 'palavras'} no capítulo`;
  }

  function parseTags(value) { return [...new Set(value.split(',').map(tag => tag.trim()).filter(Boolean))].slice(0, 20); }
  async function importTextFile(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { showToast('Esse texto passa do limite de 2 MB.'); event.target.value = ''; return; }
    try {
      const text = await file.text();
      if (!text.trim()) { showToast('Esse arquivo está vazio.'); return; }
      byId('entryContent').value = text; updateEditorCount();
      if (!byId('entryTitle').value.trim()) byId('entryTitle').value = file.name.replace(/\.(txt|md)$/i, '');
      showToast('Texto importado. Revise e guarde quando estiver pronto.');
    } catch {
      showToast('Não consegui ler esse arquivo. Tente um .txt ou .md.');
    } finally { event.target.value = ''; }
  }
  function safeFileName(name) { return name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(-100) || 'arquivo'; }
  function safeRelativePath(path) {
    return path.split(/[\\/]+/).filter(part => part && part !== '.' && part !== '..').map(safeFileName).join('/');
  }

  async function saveEntry(event) {
    event.preventDefault();
    const id = byId('entryId').value;
    const previous = id ? findEntry(id) : null;
    const title = byId('entryTitle').value.trim();
    const kind = byId('entryKind').value;
    const chapters = kind === 'book' ? readBookChapters() : [];
    if (kind === 'book' && !chapters.length) { showToast('Adicione pelo menos um capítulo ao livro.'); return; }
    const selectedFile = byId('entryFile').files?.[0] || null;
    const selectedFolderFiles = [...(byId('entryFolderFiles').files || [])];
    const isUpload = kind === 'file' || kind === 'folder';
    if (isUpload && !currentUser) { showToast('Entre na sua conta para guardar arquivos na nuvem.'); closeModals(); openAuthModal(); return; }
    if (selectedFile && selectedFile.size > MAX_FILE_SIZE) { showToast('Esse arquivo passa do limite de 50 MB.'); return; }
    if (selectedFolderFiles.length > 250) { showToast('A pasta pode ter no máximo 250 arquivos.'); return; }
    const folderBytes = selectedFolderFiles.reduce((total, file) => total + file.size, 0);
    if (selectedFolderFiles.some(file => file.size > MAX_FILE_SIZE)) { showToast('Há um arquivo na pasta que passa do limite de 50 MB.'); return; }
    if (folderBytes > 200 * 1024 * 1024) { showToast('A pasta passa do limite total de 200 MB.'); return; }
    if (kind === 'folder' && !selectedFolderFiles.length && !previous?.files?.length) { showToast('Escolha uma pasta com arquivos para guardar.'); return; }

    const entryId = previous?.id || uid();
    const uploadedPaths = [];
    const saveButton = byId('saveEntry');
    const originalButtonHTML = saveButton.innerHTML;
    let fileMeta = kind === 'file' ? previous?.file || null : null;
    let filesMeta = kind === 'folder' ? previous?.files || [] : [];
    saveButton.disabled = true;
    try {
      if (kind === 'file' && selectedFile) {
        const path = `${currentUser.id}/${entryId}/${uid()}-${safeFileName(selectedFile.name)}`;
        const { error } = await supabaseClient.storage.from('pif-files').upload(path, selectedFile, { upsert: false, contentType: selectedFile.type || 'application/octet-stream' });
        if (error) { showToast('Não consegui enviar o arquivo. Confira o armazenamento e tente novamente.'); return; }
        uploadedPaths.push(path);
        fileMeta = { path, name: selectedFile.name, size: selectedFile.size, type: selectedFile.type || 'application/octet-stream' };
      }
      if (kind === 'folder' && selectedFolderFiles.length) {
        const batchId = uid();
        const firstPath = selectedFolderFiles[0].webkitRelativePath || selectedFolderFiles[0].name;
        const rootName = firstPath.includes('/') ? firstPath.split('/')[0] : title;
        filesMeta = [];
        for (let index = 0; index < selectedFolderFiles.length; index += 1) {
          const file = selectedFolderFiles[index];
          const rawPath = file.webkitRelativePath || file.name;
          const parts = rawPath.split(/[\\/]+/).filter(part => part && part !== '.' && part !== '..');
          const relativePath = file.webkitRelativePath && parts.length > 1 ? `${safeFileName(rootName)}/${parts.slice(1).map(safeFileName).join('/')}` : `${safeFileName(title)}/${safeFileName(file.name)}`;
          const storagePath = `${currentUser.id}/${entryId}/${batchId}/${safeRelativePath(rawPath)}`;
          saveButton.textContent = `Enviando ${index + 1} de ${selectedFolderFiles.length}…`;
          const { error } = await supabaseClient.storage.from('pif-files').upload(storagePath, file, { upsert: false, contentType: file.type || 'application/octet-stream' });
          if (error) {
            if (uploadedPaths.length) await supabaseClient.storage.from('pif-files').remove(uploadedPaths);
            showToast(`Falha ao enviar ${file.name}. Confira o armazenamento e tente novamente.`);
            return;
          }
          uploadedPaths.push(storagePath);
          filesMeta.push({ path: storagePath, name: file.name, relativePath, size: file.size, type: file.type || 'application/octet-stream' });
        }
      }
    } catch {
      if (uploadedPaths.length) await supabaseClient.storage.from('pif-files').remove(uploadedPaths);
      showToast('O envio falhou. Confira sua conexão e tente guardar novamente.');
      return;
    } finally {
      saveButton.disabled = false;
      saveButton.innerHTML = originalButtonHTML;
    }

    const now = new Date().toISOString();
    const entry = {
      id: entryId, title,
      folderId: isUpload && byId('entryFolder').value === 'arquivos' ? 'arquivos' : byId('entryFolder').value,
      kind, text: isUpload ? '' : kind === 'book' ? chapters.map(chapter => `${chapter.title}\n${chapter.text}`).join('\n\n') : byId('entryContent').value,
      chapters,
      tags: parseTags(byId('entryTags').value), epigraph: isUpload ? '' : byId('entryEpigraph').value.trim(), epigraphEnd: !isUpload && byId('entryEpigraphPos').value === 'end', favorite: previous?.favorite || false,
      createdAt: previous?.createdAt || now, updatedAt: now, file: fileMeta, files: filesMeta
    };
    const replacedPaths = [previous?.file?.path, ...(previous?.files || []).map(file => file.path)].filter(Boolean).filter(path => !uploadedPaths.includes(path));
    const previousData = JSON.parse(JSON.stringify(data));
    if (previous) data.entries[data.entries.findIndex(item => item.id === id)] = entry;
    else data.entries.unshift(entry);
    if (!persist()) {
      data = previousData;
      if (uploadedPaths.length) await supabaseClient.storage.from('pif-files').remove(uploadedPaths);
      render();
      return;
    }
    if (replacedPaths.length && currentUser && supabaseClient) {
      const { error } = await supabaseClient.storage.from('pif-files').remove(replacedPaths);
      if (error) showToast('O item foi salvo, mas alguns arquivos antigos não puderam ser removidos.');
    }
    closeModals(); render(); showToast(previous ? 'Alterações guardadas.' : 'Item guardado na sua biblioteca.');
  }

  function openEntry(id) {
    const entry = findEntry(id); if (!entry) return;
    byId('detailModal').setAttribute('aria-labelledby', entry.kind === 'book' ? 'bookCoverTitle' : 'detailTitle');
    activeEntryId = id;
    try { localStorage.setItem('vv.ultimo', id); } catch {}
    const folder = findFolder(entry.folderId), info = KIND_INFO[entry.kind] || KIND_INFO.text;
    byId('detailMeta').textContent = `${info.label} · em ${folder?.name || 'Coleção'} · ${entryDate(entry)}`;
    byId('detailTitle').textContent = entry.title; detailChrome(entry);
    byId('detailTags').innerHTML = entry.tags.map(tag => `<span class="tag">${escapeHTML(tag)}</span>`).join('');
    byId('detailContent').hidden = entry.kind === 'file' || entry.kind === 'folder' || entry.kind === 'book';
    byId('bookReader').hidden = entry.kind !== 'book';
    const shownText = entry.kind === 'poem' ? entry.text.replace(/^(?:[ \t]*\r?\n)+/, '') : entry.text;
    byId('detailContent').textContent = shownText;
    byId('detailContent').classList.toggle('has-dropcap', entry.kind === 'poem' && /^["“‘'«(]?\p{L}/u.test(shownText));
    byId('detailContent').classList.toggle('poem-detail', entry.kind === 'poem');
    if (entry.kind === 'book') renderBookReader(entry);
    byId('detailFile').hidden = entry.kind !== 'file' && entry.kind !== 'folder';
    byId('detailFile').innerHTML = entry.kind === 'folder'
      ? `<strong>${entry.files.length} arquivos nesta pasta</strong><ul class="stored-file-list">${entry.files.map(file => `<li><span>${escapeHTML(file.relativePath)} <small>${formatSize(file.size)}</small></span></li>`).join('')}</ul>`
      : entry.kind === 'file' ? `${escapeHTML(entry.file?.name || 'Arquivo')} · ${formatSize(entry.file?.size || 0)}` : '';
    byId('downloadEntry').hidden = entry.kind !== 'file' && entry.kind !== 'folder';
    byId('downloadEntry').innerHTML = entry.kind === 'folder' ? 'Baixar pasta (.zip) <span>↓</span>' : 'Baixar arquivo <span>↓</span>';
    openModal(byId('detailModal')); byId('detailModal').scrollTop = 0;
  }

  function renderBookReader(entry) {
    const reader = byId('bookReader'), chapters = entry.chapters || [], folder = findFolder(entry.folderId);
    const shelf = data.entries.filter(item => item.kind === 'book' && item.folderId === entry.folderId);
    reader.innerHTML = `<div class="book-reader-layout"><main class="book-reader-main"><section class="book-cover" aria-label="Capa do livro"><span class="book-cover-mark" aria-hidden="true">V<span>&amp;</span>V</span><span class="book-cover-collection">${escapeHTML(folder?.name || 'Minha biblioteca')}</span><h3 id="bookCoverTitle">${escapeHTML(entry.title)}</h3><span class="book-cover-rule" aria-hidden="true"></span><p>${chapters.length} ${chapters.length === 1 ? 'capítulo' : 'capítulos'}</p></section><nav class="book-toc" aria-label="Capítulos do livro"><strong>Neste livro</strong>${chapters.map((chapter, index) => `<a href="#book-chapter-${index + 1}">${escapeHTML(chapter.title || `Capítulo ${index + 1}`)}</a>`).join('')}</nav><div class="book-chapters">${chapters.map((chapter, index) => { const pages = Array.isArray(chapter.pages) && chapter.pages.length ? chapter.pages : [legacyTextToBookHTML(chapter.text || '')]; return `<section class="book-reader-chapter" id="book-chapter-${index + 1}"><span class="chapter-number">CAPÍTULO ${String(index + 1).padStart(2, '0')}</span><h3>${escapeHTML(chapter.title || `Capítulo ${index + 1}`)}</h3>${chapter.subtitle ? `<p class="chapter-subtitle">${escapeHTML(chapter.subtitle)}</p>` : ''}<div class="chapter-pages">${pages.map((page, pageIndex) => `<article class="book-reading-page"><div class="chapter-text ${studioPenEnabled ? 'ink-script' : ''}">${sanitizeBookHTML(page)}</div><span class="reading-page-number">${pageIndex + 1}</span></article>`).join('')}</div></section>`; }).join('')}</div></main><aside class="book-shelf" aria-label="Livros desta coleção"><span class="book-shelf-kicker">NA MESMA ESTANTE</span><h3>${escapeHTML(folder?.name || 'Coleção')}</h3>${shelf.map(item => `<button type="button" class="shelf-book ${item.id === entry.id ? 'active' : ''}" data-shelf-book="${escapeHTML(item.id)}"><span class="shelf-book-mark" aria-hidden="true">V&amp;V</span><span><strong>${escapeHTML(item.title)}</strong><small>${(item.chapters || []).length} ${(item.chapters || []).length === 1 ? 'capítulo' : 'capítulos'}</small></span></button>`).join('')}</aside></div>`;
    $$('[data-shelf-book]', reader).forEach(button => button.addEventListener('click', () => openEntry(button.dataset.shelfBook)));
  }

  const READ_KEY = 'vv.leitura';
  function readSize() { try { return Number(localStorage.getItem(READ_KEY)) || 1; } catch { return 1; } }
  function applyReadSize(size) { byId('detailModal').style.setProperty('--read-size', size); }
  function stepReadSize(delta) {
    const next = Math.min(1.6, Math.max(0.8, Math.round((readSize() + delta) * 10) / 10));
    try { localStorage.setItem(READ_KEY, String(next)); } catch {}
    applyReadSize(next);
  }
  function stepEntry(delta) {
    const ids = filteredEntries().map(item => item.id), target = ids[ids.indexOf(activeEntryId) + delta];
    if (target) openEntry(target);
  }
  function detailChrome(entry) {
    const ids = filteredEntries().map(item => item.id), at = ids.indexOf(entry.id);
    byId('detailModal').classList.toggle('is-poem', entry.kind === 'poem');
    byId('detailModal').dataset.kind = entry.kind;
    byId('detailModal').classList.toggle('ink-script', studioPenEnabled);
    byId('penToggle').setAttribute('aria-pressed', String(studioPenEnabled));
    byId('detailEpigraphTop').textContent = byId('detailEpigraphEnd').textContent = entry.epigraph || '';
    byId('detailEpigraphTop').hidden = !entry.epigraph || entry.epigraphEnd;
    byId('detailEpigraphEnd').hidden = !entry.epigraph || !entry.epigraphEnd;
    applyReadSize(readSize());
    byId('copyEntry').hidden = entry.kind === 'file' || entry.kind === 'folder';
    byId('detailPos').textContent = at >= 0 ? `${at + 1} de ${ids.length}` : '';
    byId('prevEntry').disabled = at <= 0;
    byId('nextEntry').disabled = at < 0 || at >= ids.length - 1;
    byId('detailProgress').style.width = '0';
    applyPaper();
    if (entry.kind !== 'file' && entry.kind !== 'folder' && entry.text.trim()) {
      const words = entry.text.trim().split(/\s+/).length, verses = entry.text.split('\n').filter(line => line.trim()).length;
      byId('detailMeta').textContent += entry.kind === 'poem' ? ` · ${verses} ${verses === 1 ? 'verso' : 'versos'}` : ` · ${Math.max(1, Math.ceil(words / 200))} min de leitura`;
    }
  }

  function typeSummary(folderId) {
    const names = { poem: ['poema', 'poemas'], book: ['livro', 'livros'], text: ['texto', 'textos'], idea: ['ideia', 'ideias'], project: ['projeto', 'projetos'], file: ['arquivo', 'arquivos'], folder: ['pasta', 'pastas'] };
    const counts = {};
    data.entries.filter(entry => entry.folderId === folderId).forEach(entry => { counts[entry.kind] = (counts[entry.kind] || 0) + 1; });
    const parts = Object.entries(counts).map(([kind, n]) => `${n} ${names[kind]?.[n === 1 ? 0 : 1] || 'itens'}`);
    return parts.length ? `Reúne ${parts.join(' · ')}.` : 'Uma estante sua, ainda vazia: guarde aqui poemas, textos, ideias ou arquivos.';
  }
  function renderTypeRow() {
    const row = byId('filterRow');
    const builtInType = activeFolder === 'books' || data.folders.some(folder => folder.builtIn && folder.id === activeFolder);
    const scope = data.entries.filter(entry => activeFolder === 'all' || (activeFolder === 'favorites' ? entry.favorite : activeFolder === 'books' ? entry.kind === 'book' : entry.folderId === activeFolder));
    row.hidden = builtInType || !scope.length;
    if (builtInType) activeType = '';
    if (row.hidden) return;
    const countOf = key => scope.filter(entry => key === 'file' ? entry.kind === 'file' || entry.kind === 'folder' : entry.kind === key).length;
    if (activeType && !countOf(activeType)) activeType = '';
    const chip = (key, label, count) => `<button type="button" class="tag-chip ${activeType === key ? 'active' : ''}" data-type="${key}" aria-pressed="${activeType === key}">${label} <small>${count}</small></button>`;
    row.innerHTML = `<span class="tag-row-label">Tipo</span>${chip('', 'Todos', scope.length)}${[['poem', 'Poemas'], ['book', 'Livros'], ['text', 'Textos'], ['idea', 'Ideias'], ['project', 'Projetos'], ['file', 'Arquivos']].map(([key, label]) => countOf(key) ? chip(key, label, countOf(key)) : '').join('')}`;
    $$('[data-type]', row).forEach(button => button.addEventListener('click', () => { activeType = button.dataset.type; renderEntries(); }));
  }
  function fileCategory(entry) {
    if (entry.kind === 'folder') return 'folder';
    if (entry.kind !== 'file') return '';
    const type = entry.file?.type || '', name = (entry.file?.name || '').toLowerCase();
    if (type.startsWith('image/')) return 'image';
    if (type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf';
    return 'other';
  }
  function fileBadge(entry) {
    const category = fileCategory(entry);
    if (category === 'folder') return 'PASTA';
    if (category === 'pdf') return 'PDF';
    if (category === 'image') return 'IMAGEM';
    const name = entry.file?.name || '', ext = name.includes('.') ? name.split('.').pop() : '';
    return ext && ext.length <= 4 ? ext.toUpperCase() : 'ARQUIVO';
  }
  function renderFileTypes() {
    const row = byId('fileTypeRow');
    row.hidden = activeFolder !== 'arquivos';
    if (row.hidden) return;
    const files = data.entries.filter(entry => entry.folderId === 'arquivos');
    const chip = (key, label, count) => `<button type="button" class="tag-chip ${activeFileType === key ? 'active' : ''}" data-filetype="${key}" aria-pressed="${activeFileType === key}">${label} <small>${count}</small></button>`;
    row.innerHTML = `<span class="tag-row-label">Tipo</span>${chip('', 'Todos', files.length)}${[['pdf', 'PDFs'], ['image', 'Imagens'], ['folder', 'Pastas'], ['other', 'Outros']].map(([key, label]) => { const count = files.filter(entry => fileCategory(entry) === key).length; return count ? chip(key, label, count) : ''; }).join('')}`;
    $$('[data-filetype]', row).forEach(button => button.addEventListener('click', () => { activeFileType = button.dataset.filetype; renderEntries(); }));
  }
  function greeting() { const h = new Date().getHours(); return h < 5 ? 'Boa madrugada' : h < 12 ? 'Bom dia' : h < 18 ? 'Boa tarde' : 'Boa noite'; }
  function updateEditorCount() {
    const text = byId('entryContent').value, words = text.trim() ? text.trim().split(/\s+/).length : 0;
    const verses = byId('entryKind').value === 'poem' ? ` · ${text.split('\n').filter(line => line.trim()).length} versos` : '';
    byId('editorCount').textContent = `${words} ${words === 1 ? 'palavra' : 'palavras'}${verses} · ${text.length}/30000 caracteres`;
  }
  const PAPER_KEY = 'vv.papel';
  function paperOn() { try { return localStorage.getItem(PAPER_KEY) === '1'; } catch { return false; } }
  function applyPaper() {
    const on = paperOn();
    byId('detailModal').classList.toggle('paper', on);
    byId('paperToggle').textContent = on ? 'Noite' : 'Papel';
    byId('paperToggle').setAttribute('aria-pressed', String(on));
    byId('paperToggle').setAttribute('aria-label', on ? 'Voltar ao modo noite' : 'Ler em modo papel claro');
  }
  function renderTagRow() {
    const row = byId('tagRow');
    const scope = data.entries.filter(entry => activeFolder === 'all' || (activeFolder === 'favorites' ? entry.favorite : activeFolder === 'books' ? entry.kind === 'book' : entry.folderId === activeFolder));
    const counts = new Map();
    scope.forEach(entry => entry.tags.forEach(tag => counts.set(tag, (counts.get(tag) || 0) + 1)));
    if (activeTag && !counts.has(activeTag)) activeTag = '';
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'pt-BR')).slice(0, 14);
    row.hidden = !top.length;
    row.innerHTML = top.length ? `<span class="tag-row-label">Etiquetas</span>${top.map(([tag, n]) => `<button type="button" class="tag-chip ${tag === activeTag ? 'active' : ''}" data-tag="${escapeHTML(tag)}" aria-pressed="${tag === activeTag}">${escapeHTML(tag)} <small>${n}</small></button>`).join('')}` : '';
    $$('[data-tag]', row).forEach(button => button.addEventListener('click', () => { activeTag = activeTag === button.dataset.tag ? '' : button.dataset.tag; renderEntries(); }));
  }
  function renderResume() {
    let lastId = ''; try { lastId = localStorage.getItem('vv.ultimo') || ''; } catch {}
    const last = lastId ? findEntry(lastId) : null, hasPoems = data.entries.some(entry => entry.kind === 'poem');
    const visible = activeFolder === 'all' && !byId('searchInput').value.trim() && !activeTag && Boolean(last || hasPoems);
    byId('resumeBar').hidden = !visible;
    byId('resumeLink').hidden = !last;
    byId('randomPoem').hidden = !hasPoems;
    if (last) byId('resumeLink').innerHTML = `<strong>${escapeHTML(last.title)}</strong><span>${escapeHTML(kindText(last))} · ${escapeHTML(findFolder(last.folderId)?.name || 'Coleção')}</span>`;
  }

  function formatSize(size) {
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  }

  async function downloadEntry() {
    const entry = findEntry(activeEntryId);
    if (!entry || !currentUser) { showToast('Entre na sua conta para baixar esse conteúdo.'); return; }
    if (entry.kind === 'folder') {
      if (!window.JSZip) { showToast('O compactador não carregou. Atualize a página e tente novamente.'); return; }
      const zip = new window.JSZip();
      for (const storedFile of entry.files || []) {
        const { data: file, error } = await supabaseClient.storage.from('pif-files').download(storedFile.path);
        if (error) { showToast(`Não consegui baixar ${storedFile.name}. Confira sua conexão.`); return; }
        zip.file(storedFile.relativePath || storedFile.name, file);
      }
      try {
        const archive = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
        triggerDownload(archive, `${safeFileName(entry.title)}.zip`);
      } catch { showToast('Não consegui montar o ZIP desta pasta.'); }
      return;
    }
    if (!entry.file?.path) { showToast('Esse item não tem um arquivo disponível para baixar.'); return; }
    const { data: file, error } = await supabaseClient.storage.from('pif-files').download(entry.file.path);
    if (error) { showToast('Não consegui baixar o arquivo. Confira sua conexão.'); return; }
    triggerDownload(file, entry.file.name);
  }

  function triggerDownload(file, filename) {
    const url = URL.createObjectURL(file), link = document.createElement('a');
    link.href = url; link.download = filename; document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function storedPathsPreview(entry) { return Boolean(entry.file?.path || entry.files?.length); }
  async function deleteEntry() {
    const entry = findEntry(activeEntryId);
    if (!entry || !window.confirm(`Apagar “${entry.title}” para sempre?${storedPathsPreview(entry) ? ' Os arquivos guardados nele também serão removidos.' : ''} Esta ação não pode ser desfeita.`)) return;
    const storedPaths = [entry.file?.path, ...(entry.files || []).map(file => file.path)].filter(Boolean);
    if (storedPaths.length && currentUser) {
      const { error } = await supabaseClient.storage.from('pif-files').remove(storedPaths);
      if (error) { showToast('Não consegui remover o arquivo da nuvem. Tente novamente.'); return; }
    }
    const previousData = JSON.parse(JSON.stringify(data));
    data.entries = data.entries.filter(item => item.id !== entry.id);
    if (!persist()) { data = previousData; render(); return; }
    closeModals(); activeEntryId = null; render(); showToast('Item apagado.');
  }

  function toggleFavorite(id) {
    const entry = findEntry(id); if (!entry) return;
    entry.favorite = !entry.favorite; entry.updatedAt = new Date().toISOString(); persist(); render();
    showToast(entry.favorite ? 'Adicionado aos favoritos.' : 'Removido dos favoritos.');
  }

  function openFolderModal(folder = null) {
    byId('folderForm').reset();
    byId('folderEditId').value = folder?.id || ''; byId('folderName').value = folder?.name || '';
    byId('folderModalTitle').innerHTML = folder ? 'Renomear coleção<span class="title-dot">.</span>' : 'Uma coleção nova<span class="title-dot">.</span>';
    byId('folderSubmit').innerHTML = folder ? 'Salvar nome <span>→</span>' : 'Criar coleção <span>→</span>';
    openModal(byId('folderModal')); setTimeout(() => byId('folderName').focus(), 40);
  }
  function createFolder(event) {
    event.preventDefault();
    const name = byId('folderName').value.trim();
    if (!name) return;
    const editId = byId('folderEditId').value;
    if (data.folders.some(folder => folder.id !== editId && folder.name.toLocaleLowerCase('pt-BR') === name.toLocaleLowerCase('pt-BR'))) { showToast('Já existe uma coleção com esse nome.'); return; }
    if (editId) {
      const target = findFolder(editId);
      if (target && !target.builtIn) { target.name = name; persist(); closeModals(); render(); showToast('Coleção renomeada.'); }
      return;
    }
    const folder = { id: `custom-${uid()}`, name, icon: '▣', builtIn: false };
    data.folders.push(folder); persist(); closeModals(); render(); selectFolder(folder.id); showToast('Coleção criada.');
  }

  function deleteFolder(id) {
    const folder = findFolder(id); if (!folder || folder.builtIn) return;
    const count = folderCount(id);
    if (!window.confirm(`Apagar a coleção “${folder.name}”? ${count ? `${count} ${count === 1 ? 'item será movido' : 'itens serão movidos'} para Anotações.` : ''}`)) return;
    const previousData = JSON.parse(JSON.stringify(data));
    data.entries.forEach(entry => { if (entry.folderId === id) { entry.folderId = 'anotacoes'; entry.updatedAt = new Date().toISOString(); } });
    data.folders = data.folders.filter(item => item.id !== id);
    if (activeFolder === id) activeFolder = 'all';
    if (!persist()) { data = previousData; render(); return; }
    render(); showToast('Coleção removida. Os itens foram movidos para Anotações.');
  }

  function openImportPicker() { byId('backupFile').click(); }
  function setSidebar(open) { byId('sidebar').classList.toggle('open', open); byId('scrim').hidden = !open; byId('menuToggle').setAttribute('aria-expanded', String(open)); }
  function closeSidebar() { setSidebar(false); }

  // Navigation and filters
  $$('[data-folder]').forEach(button => button.addEventListener('click', () => selectFolder(button.dataset.folder)));
  $$('.filter-chip').forEach(button => button.addEventListener('click', () => {
    activeKind = button.dataset.kind; $$('.filter-chip').forEach(chip => chip.classList.toggle('active', chip === button)); renderEntries();
  }));
  byId('searchInput').addEventListener('input', renderEntries);
  byId('sortSelect').addEventListener('change', renderEntries);
  document.addEventListener('keydown', event => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); byId('searchInput').focus(); } if (event.key === 'Escape') closeSidebar(); });
  byId('menuToggle').addEventListener('click', () => setSidebar(!byId('sidebar').classList.contains('open')));
  byId('scrim').addEventListener('click', closeSidebar);
  byId('newEntry').addEventListener('click', () => openEntryModal());
  $$('[data-create-kind]').forEach(button => button.addEventListener('click', () => openEntryModal(null, button.dataset.createKind)));
  byId('addFolder').addEventListener('click', () => openFolderModal());
  byId('entryKind').addEventListener('change', () => {
    const kind = byId('entryKind').value;
    const automaticFolder = { poem: 'poemas', idea: 'ideias', project: 'projetos', file: 'arquivos', folder: 'arquivos' }[kind];
    if (automaticFolder && findFolder(automaticFolder)) byId('entryFolder').value = automaticFolder;
    const editing = findEntry(byId('entryId').value);
    updateKindFields(Boolean((kind === 'file' && editing?.kind === 'file' && editing.file) || (kind === 'folder' && editing?.kind === 'folder' && editing.files?.length)));
  });
  byId('openBookWriter').addEventListener('click', () => {
    byId('bookWriterTitle').innerHTML = `${escapeHTML(byId('entryTitle').value.trim() || 'Seu livro')}<span class="title-dot">.</span>`;
    renderStudioChapters(); openModal(byId('bookWriterModal'));
    setTimeout(() => byId('studioChapterText').focus(), 50);
  });
  byId('closeBookWriter').addEventListener('click', () => { saveStudioChapter(); updateBookWriterSummary(); byId('bookWriterModal').close(); });
  byId('finishBookWriting').addEventListener('click', () => { saveStudioChapter(); updateBookWriterSummary(); byId('bookWriterModal').close(); showToast('Capítulos atualizados. Guarde o livro para salvar as mudanças.'); });
  byId('studioAddChapter').addEventListener('click', () => { saveStudioChapter(); draftBookChapters.push({ id: uid(), title: `Capítulo ${draftBookChapters.length + 1}`, subtitle: '', text: '', pages: ['<p><br></p>'] }); activeDraftChapter = draftBookChapters.length - 1; renderStudioChapters(); byId('studioChapterTitle').focus(); });
  byId('studioRemoveChapter').addEventListener('click', () => { if (draftBookChapters.length <= 1) return; draftBookChapters.splice(activeDraftChapter, 1); activeDraftChapter = Math.max(0, activeDraftChapter - 1); renderStudioChapters(); updateBookWriterSummary(); });
  byId('studioChapterTitle').addEventListener('input', () => { draftBookChapters[activeDraftChapter].title = byId('studioChapterTitle').value; const button = $(`[data-studio-chapter="${activeDraftChapter}"]`, byId('studioChapterList')); if (button) button.querySelector('strong').textContent = byId('studioChapterTitle').value.trim() || `Capítulo ${activeDraftChapter + 1}`; });
  byId('studioChapterSubtitle').addEventListener('input', () => { draftBookChapters[activeDraftChapter].subtitle = byId('studioChapterSubtitle').value; });
  byId('bookPagesContainer').addEventListener('focusin', event => {
    const editor = event.target.closest('.book-page-editor'); if (!editor) return;
    saveAllStudioPages(); activeDraftPage = Number(editor.dataset.pageIndex);
    byId('bookPagesContainer').querySelectorAll('.book-page-editor').forEach(item => item.removeAttribute('id'));
    editor.id = 'studioChapterText';
  });
  byId('bookPagesContainer').addEventListener('input', event => {
    const editor = event.target.closest('.book-page-editor'); if (!editor) return;
    activeDraftPage = Number(editor.dataset.pageIndex); saveAllStudioPages();
    draftBookChapters[activeDraftChapter].text = draftBookChapters[activeDraftChapter].pages.map(bookHTMLToText).filter(Boolean).join('\n\n');
    updateStudioWordCount(); requestAnimationFrame(() => paginateStudioPages(activeDraftPage));
  });
  byId('bookPagesContainer').addEventListener('keydown', event => {
    const editor = event.target.closest('.book-page-editor'); if (!editor) return;
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); byId('studioAddPage').click(); }
  });
  byId('studioPenToggle').addEventListener('click', () => { studioPenEnabled = !studioPenEnabled; $$('.book-page-editor', byId('bookPagesContainer')).forEach(editor => editor.classList.toggle('ink-script', studioPenEnabled)); byId('studioPenToggle').setAttribute('aria-pressed', String(studioPenEnabled)); });
  byId('studioRemovePage').addEventListener('click', () => {
    const chapter = draftBookChapters[activeDraftChapter]; if (!chapter) return;
    if (!window.confirm(`Apagar a página ${activeDraftPage + 1} e todo o texto dela?`)) return;
    saveAllStudioPages();
    if (chapter.pages.length === 1) chapter.pages[0] = '<p><br></p>';
    else chapter.pages.splice(activeDraftPage, 1);
    activeDraftPage = Math.max(0, Math.min(activeDraftPage, chapter.pages.length - 1)); renderStudioPages(activeDraftPage); showToast('Página apagada.');
  });
  byId('studioAddPage').addEventListener('click', () => {
    const chapter = draftBookChapters[activeDraftChapter]; saveAllStudioPages();
    chapter.pages.splice(activeDraftPage + 1, 0, '<p><br></p>'); activeDraftPage++;
    renderStudioPages(activeDraftPage); byId('studioChapterText').focus();
  });
  document.addEventListener('selectionchange', () => { const selection = window.getSelection(), editor = byId('studioChapterText'); if (selection?.rangeCount && editor?.contains(selection.anchorNode) && editor.contains(selection.focusNode)) savedBookRange = selection.getRangeAt(0).cloneRange(); });
  $$('.book-format-toolbar button').forEach(button => button.addEventListener('mousedown', event => event.preventDefault()));
  $$('[data-book-command]').forEach(button => button.addEventListener('click', () => { byId('studioChapterText').focus(); restoreBookSelection(); document.execCommand(button.dataset.bookCommand, false); saveStudioPage(); updateStudioWordCount(); }));
  byId('bookBlockStyle').addEventListener('change', event => { byId('studioChapterText').focus(); restoreBookSelection(); document.execCommand('formatBlock', false, event.target.value); saveStudioPage(); });
  byId('studioUndo').addEventListener('click', () => { byId('studioChapterText').focus(); restoreBookSelection(); document.execCommand('undo'); saveStudioPage(); updateStudioWordCount(); });
  byId('studioRedo').addEventListener('click', () => { byId('studioChapterText').focus(); restoreBookSelection(); document.execCommand('redo'); saveStudioPage(); updateStudioWordCount(); });
  byId('penToggle').addEventListener('click', () => { studioPenEnabled = !studioPenEnabled; byId('detailModal').classList.toggle('ink-script', studioPenEnabled); byId('penToggle').setAttribute('aria-pressed', String(studioPenEnabled)); $$('.chapter-text', byId('bookReader')).forEach(text => text.classList.toggle('ink-script', studioPenEnabled)); });
  if (!('webkitdirectory' in document.createElement('input'))) {
    byId('entryKind').querySelector('option[value="folder"]').disabled = true;
    byId('folderPickerFallback').hidden = false;
  }
  byId('entryFolderFiles').addEventListener('change', event => {
    const file = event.target.files?.[0];
    const firstPath = file?.webkitRelativePath || '';
    const folderName = firstPath.includes('/') ? firstPath.split('/')[0] : '';
    if (folderName && !byId('entryTitle').value.trim()) byId('entryTitle').value = folderName;
  });
  byId('textImportFile').addEventListener('change', importTextFile);
  byId('entryForm').addEventListener('submit', saveEntry);
  byId('folderForm').addEventListener('submit', createFolder);
  byId('editEntry').addEventListener('click', () => { const entry = findEntry(activeEntryId); if (entry) { closeModals(); openEntryModal(entry); } });
  byId('deleteEntry').addEventListener('click', deleteEntry);
  byId('downloadEntry').addEventListener('click', downloadEntry);
  byId('exportData').addEventListener('click', exportBackup);
  byId('importData').addEventListener('click', openImportPicker);
  byId('backupFile').addEventListener('change', event => importBackup(event.target.files?.[0]));
  byId('mergeBackup').addEventListener('click', () => { if (pendingBackup) applyBackup(pendingBackup, false); });
  byId('replaceBackup').addEventListener('click', () => { if (pendingBackup) applyBackup(pendingBackup, true); });
  byId('authButton').addEventListener('click', () => currentUser ? signOut() : openAuthModal());
  byId('authForm').addEventListener('submit', event => { event.preventDefault(); signIn(); });
  byId('createAccount').addEventListener('click', createAccount);
  $$('[data-close-modal]').forEach(button => button.addEventListener('click', closeModals));
  $$('dialog').forEach(dialog => dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); }));

  byId('fontSmaller').addEventListener('click', () => stepReadSize(-0.1));
  byId('fontBigger').addEventListener('click', () => stepReadSize(0.1));
  byId('prevEntry').addEventListener('click', () => stepEntry(-1));
  byId('nextEntry').addEventListener('click', () => stepEntry(1));
  byId('copyEntry').addEventListener('click', async () => {
    const entry = findEntry(activeEntryId); if (!entry) return;
    try { await navigator.clipboard.writeText(entry.text); showToast('Texto copiado.'); } catch { showToast('Não consegui copiar o texto.'); }
  });
  byId('detailModal').addEventListener('scroll', () => {
    const box = byId('detailModal'), max = box.scrollHeight - box.clientHeight;
    byId('detailProgress').style.width = max > 0 ? `${Math.min(100, box.scrollTop / max * 100)}%` : '0';
  });
  document.addEventListener('keydown', event => {
    if (!byId('detailModal').open || event.target.closest('input, textarea, select') || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === 'ArrowRight') stepEntry(1);
    if (event.key === 'ArrowLeft') stepEntry(-1);
  });

  byId('entryContent').addEventListener('input', updateEditorCount);
  byId('entryKind').addEventListener('change', updateEditorCount);
  byId('paperToggle').addEventListener('click', () => { try { localStorage.setItem(PAPER_KEY, paperOn() ? '0' : '1'); } catch {} applyPaper(); });
  byId('resumeLink').addEventListener('click', () => { let id = ''; try { id = localStorage.getItem('vv.ultimo') || ''; } catch {} if (findEntry(id)) openEntry(id); });
  byId('randomPoem').addEventListener('click', () => {
    const poems = data.entries.filter(entry => entry.kind === 'poem');
    if (poems.length) openEntry(poems[Math.floor(Math.random() * poems.length)].id);
  });

  render(); updateAuthView(); initializeAuth();
})();
