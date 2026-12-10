' Used by the scheduled task from "agent.ps1 install": runs the keep-running check
' with no window, so nothing flashes on screen every 5 minutes. It only ever runs "autostart".
Option Explicit
Dim fso, dir, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
cmd = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & dir & "\agent.ps1"" autostart"
CreateObject("WScript.Shell").Run cmd, 0, False
