; Custom NSIS hooks for a clean, versioned uninstall.
; FFmpeg wordt in $INSTDIR gezet; die map wist electron-builder al.
; Electron-caches in AppData worden hier extra opgeruimd.

; 1.4.0-1.4.1 kept speech recognition (whisper/, up to 1.9 GB) inside $INSTDIR, which an update
; wipes. Move it to the app's AppData folder before the old version is removed; the app itself
; now stores it there. Best effort: if the move fails, the app offers the download again.
!macro customInit
  ${If} ${FileExists} "$INSTDIR\whisper\*.*"
  ${AndIfNot} ${FileExists} "$APPDATA\${APP_PACKAGE_NAME}\whisper\*.*"
    CreateDirectory "$APPDATA\${APP_PACKAGE_NAME}"
    Rename "$INSTDIR\whisper" "$APPDATA\${APP_PACKAGE_NAME}\whisper"
  ${EndIf}
!macroend

!macro customUnInstall
  ; Alleen bij echte uninstall: AppData opruimen.
  ; Bij auto-update (${isUpdated}) GEEN snelkoppelingen of data wissen —
  ; anders verdwijnt de app uit het Startmenu na een update.
  ${ifNot} ${isUpdated}
    SetShellVarContext current
    RMDir /r "$APPDATA\${APP_PACKAGE_NAME}"
    RMDir /r "$LOCALAPPDATA\${APP_PACKAGE_NAME}"
    !ifdef APP_FILENAME
      RMDir /r "$APPDATA\${APP_FILENAME}"
      RMDir /r "$LOCALAPPDATA\${APP_FILENAME}"
    !endif
    !ifdef APP_PRODUCT_FILENAME
      RMDir /r "$APPDATA\${APP_PRODUCT_FILENAME}"
      RMDir /r "$LOCALAPPDATA\${APP_PRODUCT_FILENAME}"
    !endif
    ; Oude locatie uit eerdere builds (AppData\VideoCompressor).
    RMDir /r "$APPDATA\VideoCompressor"
    RMDir /r "$LOCALAPPDATA\VideoCompressor"
    Delete "$DESKTOP\Video Compressor.lnk"
    Delete "$SMPROGRAMS\Video Compressor.lnk"
  ${endIf}
!macroend
