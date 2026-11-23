; Ultima pagină a installerului: iconiță pe Desktop (opțională) și pornirea aplicației.

; NSIS 3.04 nu traduce pagina de alegere a utilizatorilor în română.
; Româna este prima în installerLanguages, deci NSIS consumă aceste definiții pentru ea.
!define MULTIUSER_TEXT_INSTALLMODE_TITLE "Alege utilizatorii"
!define MULTIUSER_TEXT_INSTALLMODE_SUBTITLE "Alege pentru ce utilizatori vrei să instalezi $(^NameDA)."
!define MULTIUSER_INNERTEXT_INSTALLMODE_TOP "Alege dacă instalezi $(^NameDA) doar pentru tine sau pentru toți utilizatorii acestui calculator. $(^ClickNext)"
!define MULTIUSER_INNERTEXT_INSTALLMODE_ALLUSERS "Instalează pentru toți utilizatorii"
!define MULTIUSER_INNERTEXT_INSTALLMODE_CURRENTUSER "Instalează doar pentru mine"

LangString TrullyFinishTitle 1048 "Trully e instalat"
LangString TrullyFinishTitle 1033 "Trully is installed"
LangString TrullyFinishText 1048 "Poți trimite acum filmele de pe calculator pe televizor.$\r$\n$\r$\nDacă Windows cere acces la rețea, alege Rețele private ca televizorul să poată citi filmul."
LangString TrullyFinishText 1033 "You can now cast movies from your PC to your TV.$\r$\n$\r$\nIf Windows asks for network access, allow Private networks so your TV can access the movie."
LangString TrullyDesktopText 1048 "Pune o iconiță pe Desktop"
LangString TrullyDesktopText 1033 "Create a desktop shortcut"
LangString TrullyStartText 1048 "Pornește Trully"
LangString TrullyStartText 1033 "Launch Trully"

!macro customFinishPage
  !define MUI_FINISHPAGE_TITLE "$(TrullyFinishTitle)"
  !define MUI_FINISHPAGE_TEXT "$(TrullyFinishText)"
  !define MUI_FINISHPAGE_SHOWREADME
  !define MUI_FINISHPAGE_SHOWREADME_TEXT "$(TrullyDesktopText)"
  !define MUI_FINISHPAGE_SHOWREADME_FUNCTION TrullyDesktopShortcut
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_TEXT "$(TrullyStartText)"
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

!macro customInstall
  ClearErrors
  FileOpen $0 "$INSTDIR\installer-language.txt" w
  ${IfNot} ${Errors}
    ${If} $LANGUAGE == 1033
      FileWrite $0 "en"
    ${Else}
      FileWrite $0 "ro"
    ${EndIf}
    FileClose $0
  ${EndIf}
  ClearErrors
!macroend

!macro customUnInstall
  Delete "$DESKTOP\Trully.lnk"
  Delete "$INSTDIR\installer-language.txt"
!macroend
