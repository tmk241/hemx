//! The kinds of names a build deals in, each its own type: a template's
//! generated module, a resource's symbol and a Rust identifier are all text,
//! and stand side by side wherever a resource is made.

use std::borrow::Borrow;
use std::fmt;
use std::io;
use std::path::Path;

use crate::artifact::relative_identity;

macro_rules! text_name {
    ($name:ident) => {
        impl $name {
            pub(crate) fn as_str(&self) -> &str {
                &self.0
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(&self.0)
            }
        }

        // Tests name resources without a template on disk.
        #[cfg(test)]
        impl From<&str> for $name {
            fn from(name: &str) -> Self {
                Self(name.to_owned())
            }
        }
    };
}

/// A name generated code can declare: neither a keyword nor `_`.
#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(crate) struct RustIdent(String);
text_name!(RustIdent);

impl RustIdent {
    pub(crate) fn parse(name: &str) -> Option<Self> {
        let mut chars = name.chars();
        let first = chars.next()?;
        let starts = first == '_' || first.is_ascii_alphabetic();
        if !starts || chars.any(|ch| !(ch == '_' || ch.is_ascii_alphanumeric())) {
            return None;
        }
        // syn rejects Rust keywords and `_`; `gen` is reserved in edition 2024.
        if syn::parse_str::<syn::Ident>(name).is_err() || name == "gen" {
            return None;
        }
        Some(Self(name.to_owned()))
    }
}

/// Maps by identifier are asked for authored names, which are plain text.
impl Borrow<str> for RustIdent {
    fn borrow(&self) -> &str {
        &self.0
    }
}

/// The module a template's resources are generated into, named after its file.
#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(crate) struct TemplateModule(String);
text_name!(TemplateModule);

impl TemplateModule {
    pub(crate) fn of(root: &Path, path: &Path) -> io::Result<Self> {
        let invalid = |message: String| io::Error::new(io::ErrorKind::InvalidData, message);
        let relative = relative_identity(root, path)?;
        let stem = relative
            .file_stem()
            .and_then(|stem| stem.to_str())
            .ok_or_else(|| invalid(format!("invalid template path `{}`", path.display())))?;
        if stem == "__hemx_surface" {
            return Err(invalid(format!(
                "{}: template module `{stem}` collides with a generated item",
                path.display()
            )));
        }
        RustIdent::parse(stem)
            .map(|ident| Self(ident.0))
            .ok_or_else(|| {
                invalid(format!(
                    "invalid template name `{stem}`; expected a Rust module identifier"
                ))
            })
    }
}

/// A resource's identity, `template.heml::name`, from which its ID follows.
#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(crate) struct Symbol(String);
text_name!(Symbol);

impl Symbol {
    pub(crate) fn of(root: &Path, path: &Path, name: &str) -> io::Result<Self> {
        let relative = relative_identity(root, path)?;
        let relative = relative.to_str().ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidData,
                format!("{}: template identity must be UTF-8", path.display()),
            )
        })?;
        Ok(Self(format!("{}::{name}", relative.replace('\\', "/"))))
    }
}

/// Where Rust code finds a slot: its template's module, then its name. Two
/// templates may therefore use the same slot name.
#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(crate) struct SlotPath {
    pub(crate) module: TemplateModule,
    pub(crate) name: RustIdent,
}

#[cfg(test)]
pub(crate) fn slot_path(module: &str, name: &str) -> SlotPath {
    SlotPath {
        module: module.into(),
        name: name.into(),
    }
}
