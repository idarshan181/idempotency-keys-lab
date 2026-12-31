# Walkthrough: check I understand it

Answer these without looking at the code. Then check against the code and the running demo.

1. Turn on "Delay 2 s" and "Drop response", keep "Protected mode" on, tick "Retry ×3 on error", then click "Send 5 at once" once. How many attempts (A1, A2, …) appear under "Worked steps" in total, what does the Outcome cell say on the last attempt of each of the five requests, and how many charges are in the ledger? Use the timings to explain each number.
2. Click "Reset", switch every fault off, and tick "Lock key (reuse it)". Click "Pay" four times, waiting for each answer, with "Protected mode" off, on, off, then on. Predict the Outcome cell of each attempt, the "stored key" column of every ledger row, and the number of rows under "Key rows". Why does the fourth click get that particular answer?
3. Lock the key, turn on "Crash after charge" and click "Pay". When the page says "live" again, set "Key TTL" to 60 s. Compare two separate runs of this, starting each with "Reset": in one your next "Pay" comes 40 s after the first, in the other it comes 90 s after. For each run, what do the Key and Charge cells show, how many charges are in the ledger, and what information did the server still have when it decided?
