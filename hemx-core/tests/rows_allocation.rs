use hemx_core::{
    BuildFingerprint, Effect, IntoEffect, ResourceId, ResourceKind, ResourceRef, SafeHtml,
    WireError,
};
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

struct CountingAllocator;
static COUNTING: AtomicBool = AtomicBool::new(false);
static ALLOCATIONS: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for CountingAllocator {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        if COUNTING.load(Ordering::Relaxed) {
            ALLOCATIONS.fetch_add(1, Ordering::Relaxed);
        }
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static ALLOCATOR: CountingAllocator = CountingAllocator;

// This binary has one test, so counting cannot race another test's allocations.
#[test]
fn excess_rows_are_rejected_before_allocating_scratch_vectors() {
    let batch = Effect::Rows {
        target: ResourceRef::unscoped(ResourceId::new(ResourceKind::Slot, 1)),
        order: vec!["a".into()],
        rows: vec![
            ("a".into(), SafeHtml::trusted("")),
            ("b".into(), SafeHtml::trusted("")),
        ],
    }
    .into_batch(BuildFingerprint(1));
    COUNTING.store(true, Ordering::Relaxed);
    let result = batch.to_wire();
    COUNTING.store(false, Ordering::Relaxed);
    assert_eq!(result, Err(WireError::InvalidRows));
    assert_eq!(ALLOCATIONS.load(Ordering::Relaxed), 0);
}
