/**
 * 造一个只含「名字 / 宿主 / HttpOnly 标记」的合成 Chrome profile。
 *
 * 用途：让凭据相关的守护不再依赖「本机恰好登录过哪一站」。
 * 这里**不写任何 cookie value**，只造 sqlite 里被指纹读取的元数据列。
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CREATE_DB = `
import json
import sqlite3
import sys

db_path, payload = sys.argv[1:]
rows = json.loads(payload)
con = sqlite3.connect(db_path)
con.execute(
    "create table cookies ("
    "host_key text, name text, creation_utc integer, expires_utc integer, "
    "is_persistent integer, encrypted_value blob, is_httponly integer)"
)
for r in rows:
    con.execute(
        "insert into cookies values (?,?,?,?,?,?,?)",
        (
            r["host"],
            r["name"],
            13400000000000000,
            0,
            1 if r.get("persistent", True) else 0,
            sqlite3.Binary(b"x" * int(r.get("encryptedLen", 83))),
            1 if r.get("httpOnly", False) else 0,
        ),
    )
con.commit()
con.close()
`;

/**
 * @param {Array<{host:string, name:string, httpOnly?:boolean, persistent?:boolean, encryptedLen?:number}>} rows
 * @returns {string} profile 根目录；调用方负责删除
 */
export function makeCookieProfile(rows) {
  const profile = mkdtempSync(join(tmpdir(), "ai-collab-cred-fixture-"));
  mkdirSync(join(profile, "Default"), { recursive: true });
  execFileSync(
    "python3",
    ["-c", CREATE_DB, join(profile, "Default", "Cookies"), JSON.stringify(rows)],
    { encoding: "utf8" },
  );
  return profile;
}
