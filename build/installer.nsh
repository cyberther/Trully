; Ultima pagină a installerului: iconiță pe Desktop (opțională) și pornirea aplicației.

!macro customFinishPage
  !define MUI_FINISHPAGE_TITLE "Zbor e instalat"
  !define MUI_FINISHPAGE_TEXT "Poți trimite acum filmele de pe calculator pe televizor.$\r$\n$\r$\nLa prima redare, Windows te întreabă dacă Zbor poate folosi rețeaua: alege Rețele private, altfel televizorul nu poate citi filmul."
  !define MUI_FINISHPAGE_SHOWREADME
  !define MUI_FINISHPAGE_SHOWREADME_TEXT "Pune o iconiță pe Desktop"
  !define MUI_FINISHPAGE_SHOWREADME_FUNCTION ZborDesktopShortcut
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_TEXT "Pornește Zbor"
  !define MUI_FINISHPAGE_RUN_FUNCTION ZborStartApp
  !insertmacro MUI_PAGE_FINISH
!macroend

!ifndef BUILD_UNINSTALLER
Function ZborDesktopShortcut
  CreateShortCut "$DESKTOP\Zbor.lnk" "$INSTDIR\Zbor.exe" "" "$INSTDIR\Zbor.exe" 0
FunctionEnd

Function ZborStartApp
  ExecShell "" "$INSTDIR\Zbor.exe"
FunctionEnd
!endif

!macro customUnInstall
  Delete "$DESKTOP\Zbor.lnk"
!macroend
