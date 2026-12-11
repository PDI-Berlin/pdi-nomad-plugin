# Sample lifecycle regression checks

Run `node --test tests/js/sample_lifecycle.test.js` from the repository root.
The tests exercise exact entry-reference mapping, five-position growth, cutting,
repeat growth, historical availability, time-bounded history, and pagination.

## Development NOMAD verification (intra8-03)

Use a new unpublished test upload; do not edit existing production entries.
1. Check normal substrate loading, including 10 × 10 mm substrates of different
   thicknesses. Existing footprint and insert validation is unchanged.
2. Load a Thin Film Stack with a valid underlying substrate reference. Save the
   filled holder; reopen it and verify sample type, reference and existing tags.
3. Grow on the stack and examine the generated stack: inherited layers remain
   untouched, new Layer 1 and extra layers belong to the new output, and its
   physical geometry matches the actual input (not the original uncut wafer).
4. Grow independently on multiple positions; verify distinct output references
   and availability after the holder is emptied. Check manual NOMAD entries too.
5. In Substrate Processing choose a stack and create a valid cleaning, annealing,
   etching or backside coating process. Verify exact sample references and
   preserved metadata; verify the superseded sample cannot be selected.
6. For a cut substrate, grow, overgrow, and verify recursive treatment history.
   Check that a later treatment on an old parent is not inherited by its child.
7. Verify the separate starting Thin Film Stack category contains only available
   stacks without a linked growth-output ancestor, not growth sample IDs merely
   inferred from names. Confirm existing Inventory sections remain intact.
8. A stack without a usable input geometry or an accessible underlying substrate
   must not be selectable for growth. Sample cutting of stacks is intentionally
   disabled in the dashboard until native child generation is verified.

No schema changes, holder tag changes, backfill, or production migration.
