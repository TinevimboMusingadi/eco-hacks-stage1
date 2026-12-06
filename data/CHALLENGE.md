# Stage 1 · Tertiary: Hallucination Hunt

## How it works
- **90 minutes to build, then a 6-minute demo**: 3 minutes in your own words, then 3 minutes where a judge types prompts into your tool and checks the answers on screen.
- Use **CAIMEX** for all AI. Build and run everything on your own laptop.
- Your demo needs a screen the judge can type into, with results shown on screen.
- Do not edit answers by hand while the judge is testing.
- **Score:** judge prompts 60 + rubric 40.

## Hallucination Hunt  (`Hallucination-Hunt.zip`)

**The task:** build a checker that reads an AI-written answer about Mopane University's policies, splits it into separate claims, and marks each claim **TRUE** (backed by the policies) or **FALSE**, giving the clause that proves it.

**What's in the pack:**
- `mopane_university_policies_2026.pdf`: 14 policies and the Amendments Register (about 30 pages).
- `policies_text/`: the same policies as text files, easier for code to read.
- `practice_items.jsonl` and `practice_labels.csv`: 20 sample answers with the correct labels, to test your checker.

**Your demo must show:** paste any sentence or answer; every claim is marked TRUE or FALSE with its clause number.

**Why it's hard:** amendments change the rules (the Amendments Register wins over the original clause), the errors are subtle, and checking every word with AI is slow and costly.
