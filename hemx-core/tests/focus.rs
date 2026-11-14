use hemx_core::{Effect, KeyedSlot, ResourceRef, ScopeKey, Slot};

#[test]
fn typed_focus_preserves_slot_and_row_scope() {
    let slot = Slot::<String>::new(42);
    assert_eq!(
        slot.focus(),
        Effect::Focus {
            target: ResourceRef::unscoped(slot.id()),
            prevent_scroll: false,
        }
    );
    let row = KeyedSlot::<String, String>::new(43);
    assert_eq!(
        row.focus("row-7".into()),
        Effect::Focus {
            target: ResourceRef::scoped(row.id(), ScopeKey::KeyValue("row-7".into())),
            prevent_scroll: false,
        }
    );
}
