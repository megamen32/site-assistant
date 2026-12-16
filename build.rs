use std::process::Command;

fn main() {
    for path in ["web", "package.json", "package-lock.json", "tsconfig.json"] {
        println!("cargo:rerun-if-changed={path}");
    }
    let status = Command::new("npm")
        .args(["run", "build"])
        .status()
        .expect("install Node.js and run npm ci first");
    assert!(status.success(), "Site Assistant widget build failed");
}
