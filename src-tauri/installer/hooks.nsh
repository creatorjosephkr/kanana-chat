!macro NSIS_HOOK_POSTINSTALL
  CreateShortcut "$DESKTOP\카나나곰.lnk" "$INSTDIR\KananaGom.exe" "" "$INSTDIR\KananaGom.exe" 0
  CreateShortcut "$SMPROGRAMS\카나나곰.lnk" "$INSTDIR\KananaGom.exe" "" "$INSTDIR\KananaGom.exe" 0
  Delete "$DESKTOP\KananaGom.lnk"
  Delete "$SMPROGRAMS\KananaGom.lnk"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$DESKTOP\카나나곰.lnk"
  Delete "$SMPROGRAMS\카나나곰.lnk"
!macroend
