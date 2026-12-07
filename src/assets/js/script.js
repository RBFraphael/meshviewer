const remote = require('electron').remote;
const { ipcRenderer } = require('electron');
const _path = require('path');
const fs = require('fs');
const path = remote.process.platform === "win32" ? _path.win32 : _path.posix;

const MODEL_EXTENSIONS = ["OBJ", "FBX", "GLTF", "GLB", "STL"];
const IMAGE_EXTENSIONS = ["JPG", "JPEG", "PNG"];

const viewer = document.getElementById("viewer");
const playlistEl = document.getElementById("playlist");
const countEl = document.getElementById("model-count");
const filenameEl = document.getElementById("filename");
const positionEl = document.getElementById("position");
const trianglesEl = document.getElementById("triangles");
const statusMessageEl = document.getElementById("status-message");
const loadingOverlay = document.getElementById("loading-overlay");
const loadingTextEl = document.getElementById("loading-text");
const prevBtn = document.getElementById("prev-btn");
const nextBtn = document.getElementById("next-btn");
const bgColorInput = document.getElementById("bg-color-input");
const bgCurrentLabel = document.getElementById("bg-current-label");

const BG_STORAGE_KEY = "meshviewer.bg";
const DEFAULT_BG = "#6e7378";
const BG_PRESETS = {
    "#000000": "Black",
    "#1e1e1e": "Charcoal",
    "#6e7378": "Mid gray",
    "#cfcfcf": "Light gray",
    "#ffffff": "White",
    "checker": "Checkerboard"
};

let camera, scene, renderer, controls, currentObject;
let playlist = [];
let currentIndex = -1;
let loadToken = 0;

setupDragAndDrop();
setupIpc();
setupRendererBehaviour();
setupUi();
setupBackground();
setTextsByOs();
// Initial load is handled by main process via did-finish-load -> open-files.

function setupDragAndDrop() {
    viewer.ondragover = (e) => { e.preventDefault(); return false; };
    viewer.ondragleave = (e) => { e.preventDefault(); return false; };
    viewer.ondragend = (e) => { e.preventDefault(); return false; };
    viewer.ondrop = (e) => {
        e.preventDefault();
        const files = Array.from(e.dataTransfer.files || []);
        if (files.length === 0) return;
        const paths = files.map(f => f.path).filter(Boolean);
        if (paths.length === 0) return;
        handleDroppedPaths(paths);
    };

    // Also allow dropping onto the sidebar
    const sidebar = document.getElementById('sidebar');
    sidebar.ondragover = (e) => { e.preventDefault(); return false; };
    sidebar.ondrop = (e) => {
        e.preventDefault();
        const files = Array.from(e.dataTransfer.files || []);
        const paths = files.map(f => f.path).filter(Boolean);
        if (paths.length > 0) handleDroppedPaths(paths);
    };
}

function handleDroppedPaths(paths) {
    // If a single image and a model is already loaded, treat as texture
    if (paths.length === 1) {
        const ext = getExtension(paths[0]);
        if (IMAGE_EXTENSIONS.includes(ext)) {
            if (scene) {
                setTexture(fileUrl(paths[0]));
                setStatusMessage("Texture applied: " + path.basename(paths[0]));
            } else {
                setStatusMessage("Open a 3D model before applying a texture.", true);
            }
            return;
        }
    }

    // Separate immediate model files and anything else (folders/mixed) -> ask main to scan
    const modelFiles = [];
    const toScan = [];
    const textures = [];
    for (const p of paths) {
        let stat;
        try { stat = fs.statSync(p); } catch (e) { continue; }
        if (stat.isDirectory()) {
            toScan.push(p);
        } else if (stat.isFile()) {
            const ext = getExtension(p);
            if (MODEL_EXTENSIONS.includes(ext)) modelFiles.push(p);
            else if (IMAGE_EXTENSIONS.includes(ext)) textures.push(p);
            else toScan.push(p); // unknown, let main decide/ignore
        }
    }

    // If folders/mixed items were dropped, let main scan everything for consistency.
    if (toScan.length > 0) {
        const all = Array.from(new Set(paths.concat(modelFiles)));
        setStatusMessage("Scanning dropped items...");
        showLoading("Scanning dropped items...");
        ipcRenderer.send('scan-paths', all);
        return;
    }

    if (modelFiles.length > 0) {
        setPlaylist(modelFiles, { truncated: false, source: 'drop', append: false });
        return;
    }

    if (textures.length > 0) {
        if (scene) {
            setTexture(fileUrl(textures[0]));
            setStatusMessage("Texture applied: " + path.basename(textures[0]));
        } else {
            setStatusMessage("Open a 3D model before applying a texture.", true);
        }
    }
}

function setupIpc() {
    ipcRenderer.on('open-files', (e, payload) => {
        const files = (payload && payload.files) || [];
        const truncated = !!(payload && payload.truncated);
        const source = (payload && payload.source) || 'open';
        const error = payload && payload.error;
        hideLoading();
        if (error) {
            setStatusMessage("Failed to scan: " + error, true);
            return;
        }
        if (!files || files.length === 0) {
            hideLoading();
            if (source === 'folder' || source === 'drop' || source === 'argv' || source === 'second-instance' || source === 'open-files') {
                setStatusMessage("No supported 3D models found.", true);
            }
            return;
        }
        setPlaylist(files, { truncated, source, append: false });
    });

    ipcRenderer.on('open-texture', (e, filePath) => {
        if (!filePath) return;
        if (scene) {
            setTexture(fileUrl(filePath));
            setStatusMessage("Texture applied: " + path.basename(filePath));
        } else {
            // queue as a pending texture? just inform user
            setStatusMessage("Open a 3D model before applying a texture.", true);
        }
    });

    ipcRenderer.on('scan-start', () => {
        setStatusMessage("Scanning for 3D models...");
        showLoading("Scanning for 3D models...");
    });
}

function setupRendererBehaviour() {
    updateRenderer();
    window.addEventListener("resize", () => {
        resizeWindow();
    });
}

function setupUi() {
    prevBtn.addEventListener('click', () => navigate(-1));
    nextBtn.addEventListener('click', () => navigate(1));

    window.addEventListener('keydown', (e) => {
        const tag = (e.target && e.target.tagName) || '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target.isContentEditable) return;
        if (e.key === 'ArrowDown' || e.key === 'PageDown') {
            e.preventDefault();
            navigate(1);
        } else if (e.key === 'ArrowUp' || e.key === 'PageUp') {
            e.preventDefault();
            navigate(-1);
        } else if (e.key === 'Home') {
            if (playlist.length > 0) { e.preventDefault(); loadModelAtIndex(0); }
        } else if (e.key === 'End') {
            if (playlist.length > 0) { e.preventDefault(); loadModelAtIndex(playlist.length - 1); }
        }
    });

    renderPlaylist();
    updateNavButtons();
}

function getExtension(filePath) {
    // handle paths that might be URLs
    let clean = filePath;
    if (clean.startsWith('file://')) {
        try { clean = decodeURIComponent(new URL(clean).pathname); } catch (e) { /* ignore */ }
        if (remote.process.platform === 'win32' && clean.startsWith('/')) clean = clean.slice(1);
    }
    const ext = path.extname(clean).slice(1).toUpperCase();
    return ext;
}

function fileUrl(filePath) {
    // Build a proper file:// URL
    let resolved = filePath;
    try { resolved = path.resolve(filePath); } catch (e) { /* use as-is */ }
    let normalized = resolved.replace(/\\/g, '/');
    if (!normalized.startsWith('/')) normalized = '/' + normalized;
    return encodeURI('file://' + normalized).replace(/#/g, '%23').replace(/\?/g, '%3F');
}

function setPlaylist(files, opts) {
    const options = opts || {};
    const cleaned = [];
    const seen = new Set();
    for (const f of files) {
        if (!f) continue;
        const resolved = path.resolve(f);
        const ext = getExtension(resolved);
        if (!MODEL_EXTENSIONS.includes(ext)) continue;
        const key = resolved.toLowerCase ? (remote.process.platform === 'win32' ? resolved.toLowerCase() : resolved) : resolved;
        if (seen.has(key)) continue;
        seen.add(key);
        cleaned.push({
            filePath: resolved,
            name: path.basename(resolved),
            ext: ext,
            error: null
        });
    }

    playlist = cleaned;
    currentIndex = -1;
    renderPlaylist();
    updateNavButtons();
    hideLoading();

    if (playlist.length === 0) {
        setStatusMessage("No supported 3D models found.", true);
        filenameEl.textContent = "No model loaded";
        positionEl.textContent = "-";
        trianglesEl.textContent = "-";
        return;
    }

    const truncMsg = options.truncated ? ` (showing first ${playlist.length})` : '';
    setStatusMessage(`Loaded ${playlist.length} model${playlist.length === 1 ? '' : 's'}${truncMsg}.`);

    // Load the first model
    loadModelAtIndex(0);
}

function renderPlaylist() {
    playlistEl.innerHTML = '';

    if (playlist.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'playlist-empty';
        empty.textContent = 'No models loaded. Open files or a folder to build a playlist.';
        playlistEl.appendChild(empty);
        countEl.textContent = '0';
        return;
    }

    countEl.textContent = String(playlist.length);

    // Compute display names (disambiguate duplicates)
    const nameCounts = {};
    for (const item of playlist) {
        nameCounts[item.name] = (nameCounts[item.name] || 0) + 1;
    }

    playlist.forEach((item, index) => {
        const el = document.createElement('div');
        el.className = 'playlist-item' + (index === currentIndex ? ' active' : '') + (item.error ? ' error' : '');
        el.dataset.index = String(index);
        el.title = item.filePath;

        const idx = document.createElement('div');
        idx.className = 'playlist-index';
        idx.textContent = String(index + 1);

        const meta = document.createElement('div');
        meta.className = 'playlist-meta';

        const name = document.createElement('div');
        name.className = 'playlist-name';
        name.textContent = item.name;
        meta.appendChild(name);

        if (nameCounts[item.name] > 1) {
            const sub = document.createElement('div');
            sub.className = 'playlist-path';
            sub.textContent = getDisplayDir(item.filePath);
            meta.appendChild(sub);
        }

        el.appendChild(idx);
        el.appendChild(meta);

        if (item.error) {
            const badge = document.createElement('div');
            badge.className = 'playlist-badge err';
            badge.textContent = 'error';
            el.appendChild(badge);
        } else {
            const badge = document.createElement('div');
            badge.className = 'playlist-badge';
            badge.textContent = item.ext.toLowerCase();
            el.appendChild(badge);
        }

        el.addEventListener('click', () => {
            loadModelAtIndex(index);
        });

        playlistEl.appendChild(el);
    });
}

function getDisplayDir(filePath) {
    try {
        const dir = path.dirname(filePath);
        const parts = dir.split(path.sep).filter(Boolean);
        if (parts.length <= 2) return dir;
        return '...' + path.sep + parts.slice(-2).join(path.sep);
    } catch (e) {
        return '';
    }
}

function updateActivePlaylistItem() {
    const items = playlistEl.querySelectorAll('.playlist-item');
    items.forEach((el) => {
        const idx = Number(el.dataset.index);
        el.classList.toggle('active', idx === currentIndex);
        const item = playlist[idx];
        if (item) {
            el.classList.toggle('error', !!item.error);
            const badge = el.querySelector('.playlist-badge');
            if (badge) {
                if (item.error) { badge.textContent = 'error'; badge.classList.add('err'); }
                else { badge.textContent = item.ext.toLowerCase(); badge.classList.remove('err'); }
            }
        }
    });
    // scroll active into view
    const active = playlistEl.querySelector('.playlist-item.active');
    if (active) {
        const parent = playlistEl;
        const aTop = active.offsetTop;
        const aBottom = aTop + active.offsetHeight;
        if (aTop < parent.scrollTop) parent.scrollTop = aTop - 8;
        else if (aBottom > parent.scrollTop + parent.clientHeight) parent.scrollTop = aBottom - parent.clientHeight + 8;
    }
}

function updateNavButtons() {
    prevBtn.disabled = playlist.length === 0 || currentIndex <= 0;
    nextBtn.disabled = playlist.length === 0 || currentIndex >= playlist.length - 1;
}

function navigate(delta) {
    if (playlist.length === 0) return;
    const next = currentIndex + delta;
    if (next < 0 || next >= playlist.length) return;
    loadModelAtIndex(next);
}

function loadModelAtIndex(index) {
    if (index < 0 || index >= playlist.length) return;
    currentIndex = index;
    updateActivePlaylistItem();
    updateNavButtons();
    const item = playlist[index];
    loadModelFile(item);
}

function showLoading(text) {
    loadingTextEl.textContent = text || 'Loading...';
    loadingOverlay.style.display = 'flex';
}

function hideLoading() {
    loadingOverlay.style.display = 'none';
}

function setStatusMessage(msg, isError) {
    statusMessageEl.textContent = msg || '';
    statusMessageEl.classList.toggle('error', !!isError);
}

function clearStatusMessage() {
    setStatusMessage('');
}

function loadModelFile(item) {
    const filePath = item.filePath;
    const ext = item.ext;
    const url = fileUrl(filePath);
    const token = ++loadToken;

    item.error = null;
    updateActivePlaylistItem();
    filenameEl.textContent = item.name;
    positionEl.textContent = `${currentIndex + 1} / ${playlist.length}`;
    trianglesEl.textContent = '-';
    setStatusMessage(`Loading ${item.name}...`);
    showLoading(`Loading ${item.name}...`);

    const onSuccess = (object) => {
        if (token !== loadToken) return; // stale
        hideLoading();
        try {
            renderObject(object);
            item.error = null;
            setStatus(filePath);
            const truncNote = '';
            setStatusMessage('');
        } catch (err) {
            console.error(err);
            item.error = String(err && err.message ? err.message : err);
            setStatusMessage(`Failed to render ${item.name}: ${item.error}`, true);
        }
        updateActivePlaylistItem();
    };

    const onError = (err, label) => {
        if (token !== loadToken) return;
        hideLoading();
        console.error(label || 'Load error', err);
        item.error = (label || 'Failed to load') + (err && err.message ? ': ' + err.message : '');
        setStatusMessage(`${label || 'Failed to load'}: ${item.name}`, true);
        trianglesEl.textContent = '-';
        updateActivePlaylistItem();
    };

    try {
        switch (ext) {
            case 'OBJ':
                loadObj(url, filePath, token, onSuccess, onError);
                break;
            case 'FBX':
                new THREE.FBXLoader().load(url, (obj) => {
                    obj.position.set(0, 0, 0);
                    onSuccess(obj);
                }, undefined, (e) => onError(e, 'Failed to load FBX'));
                break;
            case 'GLTF':
            case 'GLB':
                new THREE.GLTFLoader().load(url, (gltf) => {
                    const obj = gltf.scene || gltf.scenes && gltf.scenes[0];
                    if (!obj) { onError(new Error('No scene in GLTF'), 'Failed to load GLTF'); return; }
                    obj.position.set(0, 0, 0);
                    onSuccess(obj);
                }, undefined, (e) => onError(e, 'Failed to load GLTF'));
                break;
            case 'STL':
                new THREE.STLLoader().load(url, (geometry) => {
                    try {
                        if (geometry && geometry.computeVertexNormals) geometry.computeVertexNormals();
                        const material = new THREE.MeshStandardMaterial({ color: 0xbfc7cf, metalness: 0.1, roughness: 0.75 });
                        const mesh = new THREE.Mesh(geometry, material);
                        mesh.position.set(0, 0, 0);
                        onSuccess(mesh);
                    } catch (err) {
                        onError(err, 'Failed to build STL mesh');
                    }
                }, undefined, (e) => onError(e, 'Failed to load STL'));
                break;
            default:
                onError(new Error('Unsupported extension'), 'Unsupported file');
        }
    } catch (err) {
        onError(err, 'Failed to load model');
    }
}

function loadObj(url, filePath, token, onSuccess, onError) {
    // Try to load MTL with same basename; if missing/fails, load OBJ with default material.
    const dir = path.dirname(filePath);
    const base = path.basename(filePath, path.extname(filePath));
    const mtlPath = path.join(dir, base + '.mtl');

    const loadWithoutMtl = (reason) => {
        if (reason) console.warn('MTL not used:', reason);
        const loader = new THREE.OBJLoader();
        loader.load(url, (obj) => {
            obj.position.set(0, 0, 0);
            // Apply a default material so it's visible
            applyDefaultMaterial(obj);
            onSuccess(obj);
        }, undefined, (e) => onError(e, 'Failed to load OBJ'));
    };

    fs.access(mtlPath, fs.constants.R_OK, (err) => {
        if (token !== loadToken) return;
        if (err) {
            // no mtl
            loadWithoutMtl('No MTL file found');
            return;
        }
        const mtlUrl = fileUrl(mtlPath);
        new THREE.MTLLoader().load(mtlUrl, (mat) => {
            if (token !== loadToken) return;
            try { mat.preload(); } catch (e) { /* ignore */ }
            const loader = new THREE.OBJLoader();
            loader.setMaterials(mat);
            loader.load(url, (obj) => {
                obj.position.set(0, 0, 0);
                onSuccess(obj);
            }, undefined, (e) => onError(e, 'Failed to load OBJ'));
        }, undefined, (e) => {
            if (token !== loadToken) return;
            console.warn('Failed to load MTL, falling back to default material', e);
            loadWithoutMtl(e);
        });
    });
}

function applyDefaultMaterial(object) {
    object.traverse((child) => {
        if (child.isMesh) {
            if (!child.material || (Array.isArray(child.material) && child.material.length === 0)) {
                child.material = new THREE.MeshStandardMaterial({ color: 0xbfc7cf, metalness: 0.1, roughness: 0.75 });
            } else if (Array.isArray(child.material)) {
                child.material = child.material.map(m => m || new THREE.MeshStandardMaterial({ color: 0xbfc7cf, metalness: 0.1, roughness: 0.75 }));
            }
            child.material.needsUpdate = true;
        }
    });
}

function ensureRenderer() {
    if (renderer && scene && camera && controls) return;

    const size = getViewerSize();
    camera = new THREE.PerspectiveCamera(45, size.width / size.height, 0.1, 100000);
    camera.position.set(10, 10, 30);

    scene = new THREE.Scene();

    const hLight = new THREE.HemisphereLight(0xffffff, 0x444444, 1.0);
    hLight.position.set(0, 200, 0);
    scene.add(hLight);

    const dLight = new THREE.DirectionalLight(0xffffff, 0.7);
    dLight.position.set(0, 200, 100);
    dLight.castShadow = true;
    scene.add(dLight);

    const dLight2 = new THREE.DirectionalLight(0xffffff, 0.35);
    dLight2.position.set(-100, 100, -100);
    scene.add(dLight2);

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(window.devicePixelRatio || 1);
    renderer.setSize(size.width, size.height);
    renderer.shadowMap.enabled = true;

    // Clear placeholder message and attach canvas
    viewer.innerHTML = '';
    viewer.appendChild(renderer.domElement);

    controls = new THREE.OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0, 0);
    controls.autoRotate = true;
    controls.autoRotateSpeed = 2;
    controls.enableDamping = true;
    controls.enablePan = false;
    controls.update();
}

function getViewerSize() {
    const w = viewer.clientWidth || window.innerWidth;
    const h = viewer.clientHeight || window.innerHeight;
    return { width: Math.max(100, w), height: Math.max(100, h) };
}

function renderObject(object) {
    ensureRenderer();

    // Remove previous object
    if (currentObject) {
        scene.remove(currentObject);
        disposeObject(currentObject);
        currentObject = null;
    }

    fixMaterials(object);
    scene.add(object);
    currentObject = object;

    frameObject(object);
    renderer.render(scene, camera);
}

function disposeObject(object) {
    if (!object) return;
    object.traverse((child) => {
        if (child.geometry) {
            try { child.geometry.dispose(); } catch (e) { /* ignore */ }
        }
        if (child.material) {
            const materials = Array.isArray(child.material) ? child.material : [child.material];
            materials.forEach((mat) => {
                if (!mat) return;
                // dispose textures
                for (const key of Object.keys(mat)) {
                    const val = mat[key];
                    if (val && val.isTexture) {
                        try { val.dispose(); } catch (e) { /* ignore */ }
                    }
                }
                try { mat.dispose(); } catch (e) { /* ignore */ }
            });
        }
    });
}

function frameObject(object) {
    const box = new THREE.Box3().setFromObject(object);
    if (box.isEmpty()) {
        // fallback
        camera.position.set(10, 10, 30);
        controls.target.set(0, 0, 0);
        controls.update();
        return;
    }

    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());

    // Guard against degenerate sizes
    const maxSize = Math.max(size.x, size.y, size.z, 0.001);
    const fitHeightDistance = maxSize / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5)));
    const fitWidthDistance = fitHeightDistance / camera.aspect;
    const distance = 1.25 * Math.max(fitHeightDistance, fitWidthDistance);

    const direction = new THREE.Vector3(1, 0.6, 1).normalize();
    camera.position.copy(center).add(direction.multiplyScalar(distance));
    camera.near = Math.max(distance / 1000, 0.01);
    camera.far = Math.max(distance * 1000, 1000);
    camera.updateProjectionMatrix();

    controls.target.copy(center);
    controls.maxDistance = distance * 20;
    controls.minDistance = Math.max(distance / 100, 0.01);
    controls.update();
}

function updateRenderer() {
    requestAnimationFrame(updateRenderer);
    if (renderer && scene && camera && controls) {
        controls.update();
        renderer.render(scene, camera);
    }
}

function resizeWindow() {
    if (!renderer || !camera) return;
    const size = getViewerSize();
    camera.aspect = size.width / size.height;
    camera.updateProjectionMatrix();
    renderer.setSize(size.width, size.height);
}

function fixMaterials(object) {
    if (!object) return;
    object.traverse((child) => {
        if (child.isMesh) {
            const materials = Array.isArray(child.material) ? child.material : [child.material];
            materials.forEach((mat) => {
                if (!mat) return;
                if (typeof mat.metalness === 'number' && mat.metalness > 0.5) {
                    // keep some metalness, but avoid overly dark look from bad imports
                    mat.metalness = Math.min(mat.metalness, 0.5);
                }
                mat.needsUpdate = true;
            });
            child.castShadow = false;
            child.receiveShadow = false;
        }
    });
}

function setTexture(file) {
    if (!scene) {
        setStatusMessage("Open a 3D model before applying a texture.", true);
        return;
    }
    const loader = new THREE.TextureLoader();
    loader.load(file, (texture) => {
        setObjectTexture(texture);
        setStatusMessage("Texture applied.");
    }, undefined, (e) => {
        console.error('Failed to load texture', e);
        setStatusMessage("Failed to load texture.", true);
    });
}

function setObjectTexture(texture, object) {
    const target = object || (currentObject || scene);
    if (!target) return;
    target.traverse((child) => {
        if (!child.isMesh || !child.material) return;
        const materials = Array.isArray(child.material) ? child.material : [child.material];
        materials.forEach((mat) => {
            if (!mat) return;
            mat.map = texture;
            mat.needsUpdate = true;
        });
    });
}

function setStatus(filePath) {
    const name = path.basename(filePath);
    filenameEl.textContent = name;
    positionEl.textContent = (currentIndex >= 0 ? `${currentIndex + 1} / ${playlist.length}` : '-');
    try {
        trianglesEl.textContent = (renderer && renderer.info && renderer.info.render)
            ? String(renderer.info.render.triangles)
            : '-';
    } catch (e) {
        trianglesEl.textContent = '-';
    }
}

function setTextsByOs() {
    if (remote.process.platform === "darwin") {
        document.getElementById("open-shortcut").innerText = "Cmd + O";
        document.getElementById("open-folder-shortcut").innerText = "Cmd + Shift + O";
    } else {
        document.getElementById("open-shortcut").innerText = "Ctrl + O";
        document.getElementById("open-folder-shortcut").innerText = "Ctrl + Shift + O";
    }
}

function setupBackground() {
    const swatches = Array.from(document.querySelectorAll('.bg-swatch[data-bg]'));
    swatches.forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.preventDefault();
            const bg = btn.getAttribute('data-bg');
            applyBackground(bg, true);
        });
    });

    if (bgColorInput) {
        bgColorInput.addEventListener('input', (e) => {
            const val = e.target.value;
            if (val) applyBackground(val, true);
        });
    }

    let saved = null;
    try { saved = localStorage.getItem(BG_STORAGE_KEY); } catch (e) { saved = null; }
    const initial = saved || DEFAULT_BG;
    applyBackground(initial, false);

    // Sync picker to initial if it's a color
    if (bgColorInput && isHexColor(initial)) {
        bgColorInput.value = initial;
    }
}

function isHexColor(value) {
    return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
}

function normalizeBg(value) {
    if (value === 'checker') return 'checker';
    if (isHexColor(value)) return value.toLowerCase();
    // allow short hex
    if (typeof value === 'string' && /^#[0-9a-fA-F]{3}$/.test(value)) {
        const r = value[1], g = value[2], b = value[3];
        return ('#' + r + r + g + g + b + b).toLowerCase();
    }
    return DEFAULT_BG;
}

function applyBackground(value, persist) {
    const bg = normalizeBg(value);
    if (!viewer) return;

    if (bg === 'checker') {
        viewer.style.backgroundColor = '#7a7a7a';
        viewer.style.backgroundImage =
            'linear-gradient(45deg, #d0d0d0 25%, transparent 25%),' +
            'linear-gradient(-45deg, #d0d0d0 25%, transparent 25%),' +
            'linear-gradient(45deg, transparent 75%, #d0d0d0 75%),' +
            'linear-gradient(-45deg, transparent 75%, #d0d0d0 75%)';
        viewer.style.backgroundSize = '24px 24px';
        viewer.style.backgroundPosition = '0 0, 0 12px, 12px -12px, -12px 0px';
    } else {
        viewer.style.backgroundColor = bg;
        viewer.style.backgroundImage = 'none';
        viewer.style.backgroundSize = '';
        viewer.style.backgroundPosition = '';
    }

    // Update active state
    const swatches = Array.from(document.querySelectorAll('.bg-swatch[data-bg]'));
    let matchedPreset = false;
    swatches.forEach((btn) => {
        const val = normalizeBg(btn.getAttribute('data-bg'));
        const active = val === bg;
        btn.classList.toggle('active', active);
        if (active) matchedPreset = true;
    });

    // Custom picker is "active" when it's a color not matching a preset swatch (except explicit same hex)
    const customLabel = document.querySelector('.bg-swatch-custom');
    if (customLabel) {
        const isCustom = isHexColor(bg) && !BG_PRESETS[bg];
        customLabel.classList.toggle('active', isCustom);
        if (isCustom && bgColorInput) bgColorInput.value = bg;
    }

    if (bgCurrentLabel) {
        bgCurrentLabel.textContent = BG_PRESETS[bg] || (isHexColor(bg) ? 'Custom' : 'Custom');
    }

    if (persist) {
        try { localStorage.setItem(BG_STORAGE_KEY, bg); } catch (e) { /* ignore */ }
    }
}
