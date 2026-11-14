fn main() {
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    // The integration tests exercise the real macros with a valid empty contract.
    std::fs::write(out.join("hemx.generated.rs"), "").unwrap();
    std::fs::write(out.join("hemx.syms"), "hemx-syms-v1\n").unwrap();
}
