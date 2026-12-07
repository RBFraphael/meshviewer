# Mesh Viewer

A simple, easy to use, 3D file viewer for Linux, macOS and Windows, built using Electron and ThreeJS.

![Meshviewer Preview](https://raw.githubusercontent.com/RBFraphael/meshviewer/master/preview.gif)

## Features

- AppImage and DEB Package available for Linux
- DMG image available for macOS
- Portable EXE and installer available for Windows
- Open FBX, OBJ (+MTL), GLTF, GLB and STL files
- **Open multiple files at once** (File > Open Files...)
- **Import a whole folder** of models recursively (File > Open Folder...)
- Sidebar playlist for browsing large model sets (click, or use Up/Down/Home/End)
- Drag & drop multiple files or folders
- Shows current model position, filename and triangle count
- Apply an image texture by dropping/opening a JPG/PNG while a model is loaded
- Viewer background presets (dark/light/checkerboard) plus custom color, remembered between launches

## Usage

- `File > Open Files...` (`Ctrl/Cmd+O`): select one or more 3D models
- `File > Open Folder...` (`Ctrl/Cmd+Shift+O`): recursively import supported models from a folder
- Drag and drop files/folders onto the window to build a playlist
- Use the sidebar (or `Up` / `Down` arrow keys) to switch models
- For OBJ models, place the matching `.mtl` next to the `.obj` (same name) for materials

## Compiling yourself

meshviewer uses electron-builder for building end-user binaries

1. Run `npm install` for installing all dependencies
2. Run `npm start` to run locally
3. Run `npm run dist` for building binaries for your current platform

## Download

https://github.com/RBFraphael/meshviewer/releases
