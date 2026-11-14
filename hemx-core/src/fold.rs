//! Lossless coalescing of declarations.
//!
//! Even repeated declarations can affect retained DOM and unsent form state.
//! Coalescing therefore preserves every operation in order, without inspecting
//! HTML, replacing declarations, or combining row transitions. It saves batch
//! envelopes and transport frames, not browser work. Side effects (Focus,
//! Scroll, Visit, Dispatch) and differing builds remain barriers.

use super::*;
use crate::wire::{MAX_BATCH_BYTES, MAX_EFFECTS};
use core::borrow::Borrow;

/// Coalesce consecutive declaration batches without changing their operations.
///
/// Consecutive batches where each [`folds_into`] its successor form a run that
/// becomes one batch while it fits the wire budget; a batch that would exceed
/// the budget starts the next run.
pub fn fold_batches(batches: impl IntoIterator<Item = EffectBatch>) -> Vec<EffectBatch> {
    let mut folded = Vec::new();
    let mut run: Option<FoldRun<EffectBatch>> = None;
    for next in batches {
        let rejected = match run.as_mut() {
            Some(open) => open.push(next).err(),
            None => Some(next),
        };
        if let Some(next) = rejected {
            folded.extend(run.replace(FoldRun::new(next)).map(FoldRun::into_batch));
        }
    }
    folded.extend(run.map(FoldRun::into_batch));
    folded
}

/// Whether two batches may belong to the same coalescing run.
///
/// Both must carry the same ABI and fingerprint and contain only Patch, Rows,
/// or RowsDelta declarations. Targets, patch modes, row keys, and delta hashes
/// do not affect eligibility: all operations remain intact. This does not check
/// the combined wire budget; [`FoldRun::push`] and [`fold_run`] check it.
pub fn folds_into(earlier: &EffectBatch, later: &EffectBatch) -> bool {
    earlier.abi_version == later.abi_version
        && earlier.fingerprint == later.fingerprint
        && earlier.ops.iter().chain(&later.ops).all(|effect| {
            matches!(
                effect,
                Effect::Patch { .. } | Effect::Rows { .. } | Effect::RowsDelta { .. }
            )
        })
}

/// Concatenate every operation of a declaration run in its original order.
///
/// Returns `None` for an empty run, differing ABIs or fingerprints, any side
/// effect, or a total exceeding `MAX_EFFECTS` or `MAX_BATCH_BYTES` (including
/// one envelope). No declarations, row HTML, steps, or hashes are rewritten.
///
/// Inputs are borrowed, so shared batches (for example `Arc<EffectBatch>` from a
/// broadcast) need not be copied individually. Individual declarations are not
/// revalidated here; encoding still validates the ABI, fields, and row structure.
pub fn fold_run<B: Borrow<EffectBatch>>(run: &[B]) -> Option<EffectBatch> {
    let (first, rest) = run.split_first()?;
    let first = first.borrow();
    if !folds_into(first, first) {
        return None;
    }
    let mut open = FoldRun::new(first);
    for batch in rest {
        open.push(batch.borrow()).ok()?;
    }
    open.fits().then(|| open.combined())
}

/// A coalescing run that grows one batch at a time. Eligibility and the
/// combined wire budget are checked as each batch arrives, so a stream needs
/// to hold no more than one open run.
pub struct FoldRun<B> {
    items: Vec<B>,
    effects: usize,
    /// Encoded size of the combined batch, with one envelope.
    bytes: usize,
    envelope: usize,
}

/// A finished run: one batch as received, or several combined into one batch
/// together with the last of them, which identifies the state the run reaches.
pub enum Coalesced<B> {
    One(B),
    Many { batch: EffectBatch, last: B },
}

impl<B: Borrow<EffectBatch>> Borrow<EffectBatch> for Coalesced<B> {
    fn borrow(&self) -> &EffectBatch {
        match self {
            Coalesced::One(batch) => batch.borrow(),
            Coalesced::Many { batch, .. } => batch,
        }
    }
}

impl<B: Borrow<EffectBatch>> FoldRun<B> {
    /// Open a run with its first batch.
    pub fn new(first: B) -> Self {
        let batch = first.borrow();
        let envelope = EffectBatch {
            abi_version: batch.abi_version,
            fingerprint: batch.fingerprint,
            ops: Vec::new(),
        }
        .encoded_len();
        Self {
            effects: batch.ops.len(),
            bytes: batch.encoded_len(),
            envelope,
            items: alloc::vec![first],
        }
    }

    /// Add `next` when it folds into this run within the wire budget; otherwise
    /// return it, so that it can open the next run.
    pub fn push(&mut self, next: B) -> Result<(), B> {
        let batch = next.borrow();
        if !folds_into(self.items[0].borrow(), batch) {
            return Err(next);
        }
        let effects = self.effects.checked_add(batch.ops.len());
        let bytes = batch
            .encoded_len()
            .checked_sub(self.envelope)
            .and_then(|added| self.bytes.checked_add(added));
        match (effects, bytes) {
            (Some(effects), Some(bytes)) if effects <= MAX_EFFECTS && bytes <= MAX_BATCH_BYTES => {
                self.effects = effects;
                self.bytes = bytes;
                self.items.push(next);
                Ok(())
            }
            _ => Err(next),
        }
    }

    /// Number of batches in the run; a run always holds its first batch.
    pub fn len(&self) -> usize {
        self.items.len()
    }

    /// Always `false`: a run is opened with its first batch.
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    /// The run as it is sent: its only batch, or all of them combined.
    pub fn finish(mut self) -> Coalesced<B> {
        if self.items.len() == 1 {
            return Coalesced::One(self.items.remove(0));
        }
        let batch = self.combined();
        match self.items.pop() {
            Some(last) => Coalesced::Many { batch, last },
            None => unreachable!("a run is opened with its first batch"),
        }
    }

    fn fits(&self) -> bool {
        self.effects <= MAX_EFFECTS && self.bytes <= MAX_BATCH_BYTES
    }

    fn combined(&self) -> EffectBatch {
        let first = self.items[0].borrow();
        let mut ops = Vec::with_capacity(self.effects);
        for batch in &self.items {
            ops.extend(batch.borrow().ops.iter().cloned());
        }
        EffectBatch {
            abi_version: first.abi_version,
            fingerprint: first.fingerprint,
            ops,
        }
    }
}

impl FoldRun<EffectBatch> {
    fn into_batch(self) -> EffectBatch {
        match self.finish() {
            Coalesced::One(batch) | Coalesced::Many { batch, .. } => batch,
        }
    }
}
