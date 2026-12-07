const { shell, app, BrowserWindow, Menu, dialog, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');

global.arguments = process.argv;

const MODEL_EXTENSIONS = new Set(['obj', 'fbx', 'gltf', 'glb', 'stl']);
const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png']);
const MAX_MODELS = 2000;

function isModelFile(filePath) {
    const ext = path.extname(filePath).slice(1).toLowerCase();
    return MODEL_EXTENSIONS.has(ext);
}

function isImageFile(filePath) {
    const ext = path.extname(filePath).slice(1).toLowerCase();
    return IMAGE_EXTENSIONS.has(ext);
}

function naturalCompare(a, b) {
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

async function scanDirectory(dir) {
    const results = [];
    const stack = [dir];
    const visited = new Set();
    while (stack.length > 0) {
        const current = stack.pop();
        let realCurrent = current;
        try {
            realCurrent = await fs.promises.realpath(current);
        } catch (e) {
            // fall back to path as-is
        }
        if (visited.has(realCurrent)) continue;
        visited.add(realCurrent);

        let entries;
        try {
            entries = await fs.promises.readdir(current, { withFileTypes: true });
        } catch (e) {
            continue;
        }
        entries.sort((a, b) => naturalCompare(a.name, b.name));
        for (let i = entries.length - 1; i >= 0; i--) {
            const entry = entries[i];
            if (entry.name.startsWith('.')) continue;
            if (entry.name === 'node_modules') continue;
            const full = path.join(current, entry.name);
            let isDir = entry.isDirectory();
            let isFile = entry.isFile();
            if (entry.isSymbolicLink()) {
                try {
                    const stat = await fs.promises.stat(full);
                    isDir = stat.isDirectory();
                    isFile = stat.isFile();
                } catch (e) {
                    continue;
                }
            }
            if (isDir) {
                stack.push(full);
            } else if (isFile && isModelFile(full)) {
                results.push(full);
                if (results.length >= MAX_MODELS) {
                    return { files: results, truncated: true };
                }
            }
        }
    }
    results.sort(naturalCompare);
    return { files: results, truncated: false };
}

async function collectModels(paths) {
    const collected = [];
    let truncated = false;
    for (const p of paths) {
        if (truncated) break;
        let stat;
        try {
            stat = await fs.promises.stat(p);
        } catch (e) {
            continue;
        }
        if (stat.isDirectory()) {
            const scanned = await scanDirectory(p);
            for (const f of scanned.files) {
                collected.push(f);
                if (collected.length >= MAX_MODELS) {
                    truncated = true;
                    break;
                }
            }
            if (scanned.truncated) truncated = true;
        } else if (stat.isFile() && isModelFile(p)) {
            collected.push(p);
            if (collected.length >= MAX_MODELS) {
                truncated = true;
                break;
            }
        }
    }
    // dedupe while preserving order
    const seen = new Set();
    const deduped = [];
    for (const f of collected) {
        const key = path.normalize(f);
        if (seen.has(key)) continue;
        seen.add(key);
        deduped.push(f);
    }
    return { files: deduped, truncated };
}

function parseArgPaths(argv) {
    // electron args: first is electron/binary, second may be '.' in dev
    const out = [];
    for (let i = 1; i < argv.length; i++) {
        const a = argv[i];
        if (!a) continue;
        if (a === '.') continue;
        if (a.startsWith('--')) continue;
        // skip the app path in packaged builds
        if (i === 1 && !path.isAbsolute(a) && !fs.existsSync(a)) continue;
        try {
            if (fs.existsSync(a)) out.push(path.resolve(a));
        } catch (e) {
            // ignore
        }
    }
    // also consider last arg even if absolute
    if (out.length === 0 && argv.length > 1) {
        const last = argv[argv.length - 1];
        if (last && !last.startsWith('--') && last !== '.' && fs.existsSync(last)) {
            out.push(path.resolve(last));
        }
    }
    return out;
}

function sendOpenFiles(win, files, options) {
    if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) return;
    if (!files || files.length === 0) return;
    const payload = {
        files: files,
        truncated: !!(options && options.truncated),
        source: (options && options.source) || 'open'
    };
    win.webContents.send('open-files', payload);
}

function sendOpenTexture(win, file) {
    if (!win || win.isDestroyed() || !win.webContents || win.webContents.isDestroyed()) return;
    if (!file) return;
    win.webContents.send('open-texture', file);
}

function createWindow() {
    registerScanPathsHandler();
    var win = new BrowserWindow({
        width: 1100,
        height: 720,
        webPreferences: {
            nodeIntegration: true,
            enableRemoteModule: true
        },
        title: "Mesh Viewer",
        icon: __dirname + "/src/icon.png"
    });

    if (app.requestSingleInstanceLock()) {
        app.on("second-instance", (e, args) => {
            const paths = parseArgPaths(args);
            if (paths.length > 0) {
                handlePaths(win, paths, 'second-instance');
            }
            if (win.isDestroyed()) return;
            if (win.isMinimized()) win.restore();
            win.focus();
        });
    } else {
        app.quit();
        return;
    }



    var menu = [
        {
            label: "File",
            submenu: [
                {
                    label: "Open Files...",
                    accelerator: "CommandOrControl+O",
                    click: () => {
                        dialog.showOpenDialog(win, {
                            title: "Select 3D file(s)",
                            filters: [
                                {
                                    name: 'All supported files',
                                    extensions: ['obj', 'fbx', 'gltf', 'glb', 'stl', 'jpg', 'jpeg', 'png']
                                },
                                { name: 'OBJ File with MTL', extensions: ['obj'] },
                                { name: "FBX File", extensions: ['fbx'] },
                                { name: "GLTF/GLB File", extensions: ['gltf', 'glb'] },
                                { name: "STL File", extensions: ['stl'] },
                                { name: "Image (Texture) File", extensions: ['jpg', 'jpeg', 'png'] }
                            ],
                            properties: ['openFile', 'multiSelections']
                        }).then(result => {
                            if (result.canceled) return;
                            if (result.filePaths && result.filePaths.length > 0) {
                                handlePaths(win, result.filePaths, 'open-files');
                            }
                        });
                    }
                },
                {
                    label: "Open Folder...",
                    accelerator: "CommandOrControl+Shift+O",
                    click: () => {
                        dialog.showOpenDialog(win, {
                            title: "Select a folder containing 3D files",
                            properties: ['openDirectory']
                        }).then(async result => {
                            if (result.canceled) return;
                            if (result.filePaths && result.filePaths.length > 0) {
                                win.webContents.send('scan-start');
                                const scanned = await collectModels(result.filePaths);
                                sendOpenFiles(win, scanned.files, { truncated: scanned.truncated, source: 'folder' });
                            }
                        });
                    }
                },
                { type: 'separator' },
                {
                    label: "Quit",
                    role: "quit"
                }
            ],
        },
        {
            label: "View",
            submenu: [
                { role: 'reload' },
                { role: 'toggleDevTools' },
                { type: 'separator' },
                { role: 'resetZoom' },
                { role: 'zoomIn' },
                { role: 'zoomOut' },
                { type: 'separator' },
                { role: 'togglefullscreen' }
            ]
        },
        {
            label: "Help",
            submenu: [
                {
                    label: "GitHub Repository",
                    click: () => {
                        shell.openExternal("https://github.com/rbfraphael/meshviewer");
                    }
                },
                {
                    label: "About",
                    click: () => {
                        const version = app.getVersion ? app.getVersion() : 'unknown';
                        let msg = "Created by: RBFraphael (rbfraphael.com.br)";
                        msg += "\nVersion: " + version;
                        msg += "\nRepository: github.com/rbfraphael/meshviewer";
                        dialog.showMessageBox(win, {
                            title: "About Mesh Viewer",
                            message: msg,
                            buttons: ['Thanks!']
                        });
                    }
                }
            ],
        }
    ];

    var winMenu = Menu.buildFromTemplate(menu);
    Menu.setApplicationMenu(winMenu);

    win.webContents.on('did-finish-load', () => {
        const argPaths = parseArgPaths(global.arguments);
        if (argPaths.length > 0) {
            handlePaths(win, argPaths, 'argv');
        }
    });

    win.loadFile(__dirname + "/src/index.html");
}

let scanPathsHandlerRegistered = false;
function registerScanPathsHandler() {
    if (scanPathsHandlerRegistered) return;
    scanPathsHandlerRegistered = true;
    ipcMain.on('scan-paths', async (event, paths) => {
        try {
            const result = await collectModels(paths || []);
            if (!event.sender || event.sender.isDestroyed()) return;
            event.sender.send('open-files', { files: result.files, truncated: result.truncated, source: 'drop' });
        } catch (e) {
            if (!event.sender || event.sender.isDestroyed()) return;
            event.sender.send('open-files', { files: [], truncated: false, source: 'drop', error: String(e) });
        }
    });
}

async function handlePaths(win, paths, source) {
    // Separate textures from model paths (folders/files)
    const textures = [];
    const modelCandidates = [];
    for (const p of paths) {
        try {
            const stat = fs.statSync(p);
            if (stat.isFile() && isImageFile(p)) {
                textures.push(p);
            } else {
                modelCandidates.push(p);
            }
        } catch (e) {
            // ignore
        }
    }

    if (modelCandidates.length > 0) {
        if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
            win.webContents.send('scan-start');
        }
        const result = await collectModels(modelCandidates);
        sendOpenFiles(win, result.files, { truncated: result.truncated, source: source });
    }

    // If user opened an image (and no models), apply as texture
    if (textures.length > 0 && modelCandidates.length === 0) {
        sendOpenTexture(win, textures[0]);
    }
}

app.whenReady().then(createWindow);

app.on("window-all-closed", () => {
    if (process.platform != "darwin") {
        app.quit();
    }
});

app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
    }
});
