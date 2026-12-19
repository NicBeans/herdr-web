' Launches herdr-web with no console window; output goes to herdr-web.log.
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
CreateObject("WScript.Shell").Run "cmd /c cd /d """ & dir & """ && node server.js >> herdr-web.log 2>&1", 0, False
