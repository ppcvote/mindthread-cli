import childProcess from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// Node's 0600 mode alone does not restrict a Windows DACL. Only pass the
// empty temporary file's path to PowerShell, never the data being saved.
function windowsAcl(file: string, set: boolean) {
  const script = `
    $ErrorActionPreference = 'Stop'
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $path = $env:MT_ACL_FILE
    ${set ? `
      $acl = New-Object Security.AccessControl.FileSecurity
      $acl.SetAccessRuleProtection($true, $false)

      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow'))
      $stream = [IO.FileStream]::new($path, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]::FullControl, [IO.FileShare]::None, 4096, [IO.FileOptions]::None, $acl)
      $stream.Dispose()` : ""}
    $acl = Get-Acl -LiteralPath $path
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    if (!$acl.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) { exit 1 }
  `;
  childProcess.execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true, stdio: "ignore", timeout: 15000,
    env: { SystemRoot: process.env.SystemRoot, MT_ACL_FILE: file },
  });
}

export function ownerOnly(file: string): boolean {
  try {
    const st = lstatSync(file);
    if (!st.isFile()) return false;
    if (process.platform !== "win32") return st.uid === process.getuid!() && (st.mode & 0o077) === 0;
    windowsAcl(file, false);
    return true;
  } catch { return false; }
}

export function writePrivate(file: string, content: string): void {
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    if (existsSync(file) && !lstatSync(file).isFile()) throw Error();

    if (process.platform === "win32") windowsAcl(temp, true);
    else writeFileSync(temp, "", { flag: "wx", mode: 0o600 });
    writeFileSync(temp, content, { flag: "r+" });
    renameSync(temp, file);
  } catch {
    rmSync(temp, { force: true });
    throw new Error(`Cannot save ${file}. Check write access and owner-only permissions${process.platform === "win32" ? " (PowerShell and NTFS required)" : ""}.`);
  }
}
