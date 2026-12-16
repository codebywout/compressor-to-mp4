# Video Compressor 1.3.5

Smoother updates and a clearer, calmer interface.

### Updates
- No more pop-up windows: a bar at the top shows when a new version is available, with release notes under **Wat is er nieuw?**.
- Download progress shows size, speed and time left, also in the Windows taskbar.
- Restarting to install is blocked while videos are still being processed, so no work is lost. Closing the app installs the update automatically.
- A failed download can be retried, with clear error messages (for example when there is no internet connection).

### Interface
- The queue fits without scrolling sideways: status and progress, and result and savings, are combined.
- Running files show time left and speed; finished files show the output name and processing time.
- The per-file size field now shows its value, and clearing it to type a new number no longer shows an error.
- Progress while adding many files, and error messages that name the file.
- The info panel shows codec, frame rate, output location, encoder and processing time.
- Less text: removed duplicate and unnecessary labels.
- A Windows notification and flashing taskbar icon when a batch finishes while you work in another window.
- Keyboard shortcuts: Ctrl+O add files, Ctrl+Enter start, Delete remove, ↑/↓ select.
- More video formats in the file picker (WEBM, M4V, MTS, MPG, WMV and more).

### Fixes
- Closing the window during processing asks for confirmation, and FFmpeg is always stopped when the app quits.
- No more false "FFmpeg wordt gecontroleerd…" error at startup.
- File names with `&` or `<` display correctly in the history.

### Installation
Download `Video-Compressor-1.3.5-Setup.exe` and run the installer. Existing installations will offer the update automatically.

Note: This release is currently unsigned, so Windows SmartScreen may display a warning.
