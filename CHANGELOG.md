# Changelog

## [Unreleased]

### Added
- Open multiple 3D files at once (File > Open Files...).
- Open a folder and recursively import supported models (File > Open Folder...).
- Sidebar playlist for browsing large model sets, with next/previous navigation and keyboard shortcuts.
- Drag-and-drop support for multiple files and folders.
- STL import support.
- Viewer background controls (Black, Charcoal, Mid-gray, Light gray, White, Checkerboard, and custom color), remembered between launches.

### Changed
- Renderer/scene is reused between model loads to avoid leaks and speed up switching.
- Loading is on-demand (only the selected model is parsed), so large folders stay responsive.
- OBJ loading now falls back to default materials when the .mtl file is missing.
- Default viewer background is now a neutral mid-gray to keep models visible.

### Fixed
- Uppercase file extensions are now handled correctly.
- Better status/error reporting when a model fails to load.

## [1.0.6] - 2020-08-28

- Allow to load textures to the current loaded model
- Display model triangles count
