def seed(store, intake):
    investigation = store.create("investigation", title="The signal archive",
        description="An example investigation · fictional records for exploring the workspace", status="active", example=True)
    sources = [
        ("Archive transmission.txt", """[Fictional example for product demonstration.]
Archive transmission
On 1977-08-15, Northstar Observatory recorded a narrow-band signal during the Perseid Survey.
The instrument log identifies Site Delta at 40.2510, -83.0490 and the receiver designation RX-7.
Mara Voss entered the observation in the Archive Index on 1977-08-16.
The source describes a transient signal; its origin remains undetermined.
Its entry points to the Calibration Report for the receiver's operating conditions.
"""),
        ("Calibration report.txt", """[Fictional example for product demonstration.]
Calibration Report
On 1977-08-14, Northstar Observatory tested receiver RX-7 before the Perseid Survey.
Ellis Ward reported an intermittent reference oscillator drift in the test log.
The report does not establish whether the drift occurred during the observation on 1977-08-15.
Mara Voss requested a comparison with a second instrument; the second instrument log is absent.
"""),
        ("Archive index.txt", """[Fictional example for product demonstration.]
Archive Index
This index was compiled in 1982 from records held by Northstar Observatory.
Its signal entry repeats the original Archive transmission and is not an independent observation.
Both documents refer to receiver RX-7 at Site Delta.
No independently acquired recording is included in this fictional example collection.
"""),
    ]
    artifacts = [intake.ingest(investigation["id"], text.encode(), title, "text/plain") for title, text in sources]
    store.create("hypothesis", investigation["id"], title="An instrumental origin remains possible",
        statement="The receiver's intermittent oscillator drift may explain the recorded signal.", status="hypothetical",
        falsification="A simultaneous independent instrument recording with stable calibration would challenge this explanation.",
        support=[artifacts[1]["id"]], challenge=[], notes="Fictional example; the calibration report does not establish causation.")
    store.create("note", investigation["id"], title="Locate the second instrument log",
        body="The missing comparison record is the strongest next evidence target. Shared terminology alone does not resolve the signal's origin.", note_type="open question")
    return investigation
