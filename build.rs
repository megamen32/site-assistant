use std::{env, fs, path::PathBuf, process::Command};

fn main() {
    for path in ["web", "package.json", "package-lock.json", "tsconfig.json"] {
        println!("cargo:rerun-if-changed={path}");
    }
    let status = Command::new("npm")
        .args(["run", "build"])
        .status()
        .expect("install Node.js and run npm ci first");
    assert!(status.success(), "Site Assistant widget build failed");
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let sdk = format!(
        "/*! Site Assistant: https://polyformproject.org/licenses/noncommercial/1.0.0\n\
         BezBrowser components:\n{}\n*/\n\
         (()=>{{'use strict';const globalThis={{}};\n{}\n\
         const driver=globalThis.BezBrowserWebMCP;\n{}\n{}\n}})();",
        include_str!("vendor/LICENSE"),
        include_str!("vendor/page.js"),
        include_str!("vendor/cursor.js").replace(
            "export function cursorExpression",
            "function cursorExpression"
        ),
        fs::read_to_string(out.join("widget.js")).unwrap()
    );
    fs::write(out.join("v1.js"), sdk).unwrap();
}
