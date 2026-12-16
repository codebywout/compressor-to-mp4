# Video Compressor 1.3.4

More reliable size limits and better results for phone videos.

### Fixes
- Files that already fit the size limit are checked again after copying to MP4; if the MP4 ends up slightly over the limit, the video is compressed instead.
- Portrait and rotated phone videos keep their shape when lowering the resolution (720p now means the short side: 1080×1920 becomes 720×1280 instead of 404×720).
- H.265 videos now play on iPhone, Mac and QuickTime (tagged as `hvc1`).
- Frame rate detection no longer breaks on recordings that report an invalid rate (some `.ts` files).
- Duration is read from the video stream when the container does not report one.
- No more repeated identical attempts when a size limit cannot be reached; you get the message right away.
- Moving the result to another drive never overwrites an existing file.
- Cancelling while streams are being copied now stops right away.

### Requirements
- Windows
- FFmpeg and FFprobe (installed automatically or separately).

### Installation
Download `Video-Compressor-1.3.4-Setup.exe` and run the installer. Existing installations will offer the update automatically.

Note: This release is currently unsigned, so Windows SmartScreen may display a warning.
