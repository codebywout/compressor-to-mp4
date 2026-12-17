; Custom NSIS hooks for a clean, versioned uninstall.
; FFmpeg en spraakherkenning staan in AppData (blijven bij updates, weg bij echte uninstall).
; Electron-caches in AppData worden hier extra opgeruimd.

; Up to 1.4.2 downloads lived in $INSTDIR (ffmpeg\, ffmpeg.json, whisper\), which an update
; wipes. Move them to the app's AppData folder before the old version is removed; the app now
; stores them there and fixes the saved FFmpeg path on start. Best effort: if a move fails, the
; app offers the download again.
!macro moveToAppData NAME
  ${If} ${FileExists} "$INSTDIR\${NAME}"
  ${AndIfNot} ${FileExists} "$APPDATA\${APP_PACKAGE_NAME}\${NAME}"
    CreateDirectory "$APPDATA\${APP_PACKAGE_NAME}"
    Rename "$INSTDIR\${NAME}" "$APPDATA\${APP_PACKAGE_NAME}\${NAME}"
  ${EndIf}
!macroend

!macro customInit
  !insertmacro moveToAppData "whisper"
  !insertmacro moveToAppData "ffmpeg"
  !insertmacro moveToAppData "ffmpeg.json"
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
