Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
cmd = "pythonw.exe """ & scriptDir & "\cli_daemon.py"""
WshShell.Run cmd, 0, False
