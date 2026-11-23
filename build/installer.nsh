; Ultima pagină a installerului: iconiță pe Desktop (opțională) și pornirea aplicației.

!macro customFinishPage
  !define MUI_FINISHPAGE_TITLE "Trully e instalat"
  !define MUI_FINISHPAGE_TEXT "Poți trimite acum filmele de pe calculator pe televizor.$\r$\n$\r$\nLa prima redare, Windows te întreabă dacă Trully poate folosi rețeaua: alege Rețele private, altfel televizorul nu poate citi filmul."
  !define MUI_FINISHPAGE_SHOWREADME
  !define MUI_FINISHPAGE_SHOWREADME_TEXT "Pune o iconiță pe Desktop"
  !define MUI_FINISHPAGE_SHOWREADME_FUNCTION TrullyDesktopShortcut
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_TEXT "Pornește Trully"
  !define MUI_FINISHPAGE_RUN_FUNCTION TrullyStartApp
  !insertmacro MUI_PAGE_FINISH
!macroend

!ifndef BUILD_UNINSTALLER
Function TrullyDesktopShortcut
  CreateShortCut "$DESKTOP\Trully.lnk" "$INSTDIR\Trully.exe" "" "$INSTDIR\Trully.exe" 0
FunctionEnd

Function TrullyStartApp
  ExecShell "" "$INSTDIR\Trully.exe"
FunctionEnd
!endif

!macro customUnInstall
  Delete "$DESKTOP\Trully.lnk"
!macroend
