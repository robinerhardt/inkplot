# Targeted corrections

Read PROFILE_GENERATION.md first. Compare the selected characters and feedback
with the supplied style, held-out lines and any new samples. Request more evidence
when needed. Use the same coordinate system and metrics. Keep every accepted
variant of a corrected character in the returned set. Keep unrelated samples
byte-for-byte or omit them in a targeted patch. Never rename existing units to
silently change unrelated words. Return a complete set for each requested unit.
Use new unique IDs for new variants. Run validate.mjs and compare the old and
new versions on the same text and seed. Explain changes to spacing or joins.
The writer reviews the proposed result before applying it. InkPlot keeps a
server revision before modifying a style. Restore it from profile history.
