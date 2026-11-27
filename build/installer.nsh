; Ultima pagină a installerului: iconiță pe Desktop (opțională) și pornirea aplicației.

; NSIS 3.04 nu traduce pagina de alegere a utilizatorilor în română.
; Româna este prima în installerLanguages, deci NSIS consumă aceste definiții pentru ea.
!define MULTIUSER_TEXT_INSTALLMODE_TITLE "Alege utilizatorii"
!define MULTIUSER_TEXT_INSTALLMODE_SUBTITLE "Alege pentru ce utilizatori vrei să instalezi $(^NameDA)."
!define MULTIUSER_INNERTEXT_INSTALLMODE_TOP "Alege dacă instalezi $(^NameDA) doar pentru tine sau pentru toți utilizatorii acestui calculator. $(^ClickNext)"
!define MULTIUSER_INNERTEXT_INSTALLMODE_ALLUSERS "Instalează pentru toți utilizatorii"
!define MULTIUSER_INNERTEXT_INSTALLMODE_CURRENTUSER "Instalează doar pentru mine"

LangString TrullyMagnetTitle 1048 "Linkuri magnet"
LangString TrullyMagnetTitle 1033 "Magnet links"
LangString TrullyMagnetTitle 1036 "Liens magnet"
LangString TrullyMagnetTitle 1040 "Link magnet"
LangString TrullyMagnetTitle 3082 "Enlaces magnet"
LangString TrullyMagnetTitle 1041 "マグネットリンク"
LangString TrullyMagnetSub 1048 "Ce deschide un link magnet din browser."
LangString TrullyMagnetSub 1033 "What opens a magnet link from your browser."
LangString TrullyMagnetSub 1036 "Ce qui ouvre un lien magnet depuis le navigateur."
LangString TrullyMagnetSub 1040 "Cosa apre un link magnet dal browser."
LangString TrullyMagnetSub 3082 "Qué abre un enlace magnet desde el navegador."
LangString TrullyMagnetSub 1041 "ブラウザーのマグネットリンクを開くアプリ。"
LangString TrullyMagnetText 1048 "Deschide linkurile magnet cu Trully"
LangString TrullyMagnetText 1033 "Open magnet links with Trully"
LangString TrullyMagnetText 1036 "Ouvrir les liens magnet avec Trully"
LangString TrullyMagnetText 1040 "Apri i link magnet con Trully"
LangString TrullyMagnetText 3082 "Abrir los enlaces magnet con Trully"
LangString TrullyMagnetText 1041 "マグネットリンクを Trully で開く"
LangString TrullyMagnetHint 1048 "Un clic pe un link magnet în browser deschide torrentul direct în Trully. Se poate schimba oricând din Trully, la Setări → Torrente."
LangString TrullyMagnetHint 1033 "Clicking a magnet link in your browser opens the torrent straight in Trully. You can change this any time in Trully, under Settings → Torrents."
LangString TrullyMagnetHint 1036 "Un clic sur un lien magnet dans le navigateur ouvre le torrent directement dans Trully. Modifiable à tout moment dans Trully, sous Réglages → Torrents."
LangString TrullyMagnetHint 1040 "Un clic su un link magnet nel browser apre il torrent direttamente in Trully. Si può cambiare in qualsiasi momento in Trully, in Impostazioni → Torrent."
LangString TrullyMagnetHint 3082 "Un clic en un enlace magnet en el navegador abre el torrent directamente en Trully. Se puede cambiar en cualquier momento en Trully, en Ajustes → Torrents."
LangString TrullyMagnetHint 1041 "ブラウザーでマグネットリンクをクリックすると、トレントが Trully で直接開きます。Trully の 設定 → トレント でいつでも変更できます。"

LangString TrullyFinishTitle 1048 "Trully e instalat"
LangString TrullyFinishTitle 1033 "Trully is installed"
LangString TrullyFinishTitle 1036 "Trully est installé"
LangString TrullyFinishTitle 1040 "Trully è installato"
LangString TrullyFinishTitle 3082 "Trully está instalado"
LangString TrullyFinishTitle 1041 "Trully をインストールしました"
LangString TrullyFinishText 1048 "Poți trimite acum filmele de pe calculator pe televizor.$\r$\n$\r$\nDacă Windows cere acces la rețea, alege Rețele private ca televizorul să poată citi filmul."
LangString TrullyFinishText 1033 "You can now cast movies from your PC to your TV.$\r$\n$\r$\nIf Windows asks for network access, allow Private networks so your TV can access the movie."
LangString TrullyFinishText 1036 "Tu peux maintenant envoyer les films de l'ordinateur vers le téléviseur.$\r$\n$\r$\nSi Windows demande l'accès au réseau, choisis Réseaux privés pour que le téléviseur puisse lire le film."
LangString TrullyFinishText 1040 "Ora puoi inviare i film dal computer al televisore.$\r$\n$\r$\nSe Windows chiede l'accesso alla rete, scegli Reti private perché il televisore possa leggere il film."
LangString TrullyFinishText 3082 "Ya puedes enviar las películas del ordenador al televisor.$\r$\n$\r$\nSi Windows pide acceso a la red, elige Redes privadas para que el televisor pueda leer la película."
LangString TrullyFinishText 1041 "パソコンの映画をテレビに送れるようになりました。$\r$\n$\r$\nWindows がネットワークへのアクセスを確認したら、テレビが映画を読み込めるよう「プライベート ネットワーク」を選んでください。"
LangString TrullyDesktopText 1048 "Pune o iconiță pe Desktop"
LangString TrullyDesktopText 1033 "Create a desktop shortcut"
LangString TrullyDesktopText 1036 "Créer une icône sur le bureau"
LangString TrullyDesktopText 1040 "Crea un collegamento sul desktop"
LangString TrullyDesktopText 3082 "Crear un acceso directo en el escritorio"
LangString TrullyDesktopText 1041 "デスクトップにショートカットを作成"
LangString TrullyStartText 1048 "Pornește Trully"
LangString TrullyStartText 1033 "Launch Trully"
LangString TrullyStartText 1036 "Lancer Trully"
LangString TrullyStartText 1040 "Avvia Trully"
LangString TrullyStartText 3082 "Iniciar Trully"
LangString TrullyStartText 1041 "Trully を起動"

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
!include nsDialogs.nsh
Var TrullyMagnetBox
Var TrullyMagnet

; pagina „Linkuri magnet”, după alegerea folderului
; (funcțiile stau în macro: aici MUI e deja încărcat)
!macro customPageAfterChangeDir
  Page custom TrullyMagnetPage TrullyMagnetLeave

Function TrullyMagnetPage
  !insertmacro MUI_HEADER_TEXT "$(TrullyMagnetTitle)" "$(TrullyMagnetSub)"
  nsDialogs::Create 1018
  Pop $0
  ${NSD_CreateCheckbox} 0 0 100% 14u "$(TrullyMagnetText)"
  Pop $TrullyMagnetBox
  ${If} $TrullyMagnet != "0"
    ${NSD_Check} $TrullyMagnetBox
  ${EndIf}
  ${NSD_CreateLabel} 0 22u 100% 40u "$(TrullyMagnetHint)"
  Pop $0
  nsDialogs::Show
FunctionEnd

Function TrullyMagnetLeave
  ${NSD_GetState} $TrullyMagnetBox $TrullyMagnet
FunctionEnd
!macroend

Function TrullyDesktopShortcut
  CreateShortCut "$DESKTOP\Trully.lnk" "$INSTDIR\Trully.exe" "" "$INSTDIR\Trully.exe" 0
FunctionEnd

Function TrullyStartApp
  ExecShell "" "$INSTDIR\Trully.exe"
FunctionEnd
!endif

!macro customInstall
  ${If} $TrullyMagnet == ${BST_CHECKED}
    WriteRegStr HKCU "Software\Classes\magnet" "" "URL:Magnet link"
    WriteRegStr HKCU "Software\Classes\magnet" "URL Protocol" ""
    WriteRegStr HKCU "Software\Classes\magnet\shell\open\command" "" '"$INSTDIR\Trully.exe" "%1"'
  ${EndIf}
  ${If} $TrullyMagnet != ""
    ClearErrors
    FileOpen $0 "$INSTDIR\installer-magnet.txt" w
    ${IfNot} ${Errors}
      ${If} $TrullyMagnet == ${BST_CHECKED}
        FileWrite $0 "on"
      ${Else}
        FileWrite $0 "off"
      ${EndIf}
      FileClose $0
    ${EndIf}
  ${EndIf}
  ClearErrors
  FileOpen $0 "$INSTDIR\installer-language.txt" w
  ${IfNot} ${Errors}
    ${If} $LANGUAGE == 1033
      FileWrite $0 "en"
    ${ElseIf} $LANGUAGE == 1036
      FileWrite $0 "fr"
    ${ElseIf} $LANGUAGE == 1040
      FileWrite $0 "it"
    ${ElseIf} $LANGUAGE == 1034
      FileWrite $0 "es"
    ${ElseIf} $LANGUAGE == 3082
      FileWrite $0 "es"
    ${ElseIf} $LANGUAGE == 1041
      FileWrite $0 "ja"
    ${Else}
      FileWrite $0 "ro"
    ${EndIf}
    FileClose $0
  ${EndIf}
  ClearErrors
!macroend

!macro customUnInstall
  Delete "$DESKTOP\Trully.lnk"
  ReadRegStr $0 HKCU "Software\Classes\magnet\shell\open\command" ""
  ${If} $0 == '"$INSTDIR\Trully.exe" "%1"'
    DeleteRegKey HKCU "Software\Classes\magnet"
  ${EndIf}
  DeleteRegValue HKCU "Software\RegisteredApplications" "Trully"
  DeleteRegKey HKCU "Software\Trully\Capabilities"
  DeleteRegKey HKCU "Software\Classes\Trully.Magnet"
  Delete "$INSTDIR\installer-language.txt"
  Delete "$INSTDIR\installer-magnet.txt"
!macroend
