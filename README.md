# Mind Map

**A workspace for understanding what you read — not just collecting it.**

**[Open Mind Map →](https://axiom-aa.github.io/mind-map-demo/)** — runs in your browser. Start your own map from a note, an article, an AI chat or a PDF, or explore an example map. No sign-up.

![The knowledge map](map.png)

**[Watch the 73-second video](mind-map-video.MP4)** — from surface reading to deep understanding: the example map, claims kept apart from facts, and your own document becoming knowledge checked against its source.

## The problem

Reading something once gives you surface-level knowledge. You meet a concept, an event or an argument, nod along, and move on, and a week later you can't say how it connects to anything else, what the strongest counterpoint was, or where you read it.

Real understanding comes from stopping at the things that matter — a person, a claim, a turning point — and going deeper: opening each one up, following it into the questions it raises, setting it against what other sources say, and writing down what *you* now think. Most tools don't support that. Notes apps hold pages, not ideas. AI chats give good answers that vanish into a scrolling history. Bookmarks pile up unread. What you have actually learned ends up scattered across a dozen apps, and none of them can show you how it fits together.

## What Mind Map does

Mind Map turns what you read — AI conversations, notes, articles, PDFs — into a map of knowledge you can work on.

- **Every idea becomes an object** you can open: a concept, person, place, event, document, claim or open question, with its own page.
- **Every piece is traced to its source.** Objects keep the exact passages they came from; links between them record their basis — *stated* in a source (the passage is quoted), *inferred* from a passage, or *added by you*.
- **Branch from anything.** Select any phrase in a source to explore it, save it as an object, link it, or ask a question about it. Explorations are anchored to the exact passage that raised them, so you can always retrace how you got somewhere.
- **Write your own understanding** on each object, kept separate from what the sources say, with every revision kept. On the map, objects you have worked through carry a gold ring; the ones without are the ones you've only read about.
- **Claims are not facts.** A claim keeps who made it and their original wording, and stays unverified until you mark it otherwise — including claims made by an AI.
- **The knowledge map** shows all of it at once: topics as clusters, the cross-topic ideas that bridge them, contradictions in red, branches you explored, and — on request — the sources behind everything.

Mind Map has two maps here. **My map** starts empty: add a note, an article, an AI chat or a PDF (or one of two sample articles), review the suggestions, and see your document on the map — its objects gathered around it, and joined to anything already on your map. The **Example map** holds a researcher's finished workspace: the history of science (Marie Curie), medicine (Semmelweis and childbed fever), law (*Donoghue v Stevenson* and the 2024 *Finch* climate case), trade policy (the African Continental Free Trade Area) and sustainability policy in the EU, the UK and the US — the carbon border taxes, the net-zero laws, the US policy reversal — including what Europe's carbon border tax means for African exporters. Contested positions appear as claims attributed to whoever holds them, side by side. Take the two-minute tour from the welcome card.

## The design — Observatory

A dark "observatory" interface with research-tool precision. Every object type has its own shape, the same everywhere; colour is reserved for data — object types and the meaning of each link. How a link is known (stated in a source, inferred, added by you) is shown as a line pattern, never a colour, and gold is used only for the ring that marks your own understanding. Newsreader for reading, IBM Plex for the interface. On phones the inspector is a bottom sheet over the map.

## Design principles

1. **Provenance first.** Nothing enters the map without a source or your say-so, and the basis of every link is visible.
2. **Keep kinds of knowledge apart.** What a source states, what is inferred from it, what merely appears in the same place, and what you think are recorded — and drawn — differently.
3. **Suggestions propose; you decide.** Mind Map can suggest objects and links, each with its evidence and reasoning, but they wait in a review queue until you accept them. Automatic suggestions are held to a strict "is this worth an object?" test; anything you select yourself is never second-guessed.
4. **Your understanding is the point.** The map is a means to the step that turns reading into knowing: writing what you understand in your own words.
5. **Local-first.** The app works offline; your data lives on your own devices and your own server.

## How AI is used — on request, cheaply, and checked

AI suggestions run only when asked for. In the owner's own copy they go through the owner's server, which holds the API key. In this public version they go through a small relay (a Cloudflare Worker) that holds the key, limits each visitor to a few runs a day, and sits under a $1-a-month spending cap; the visitor is asked first, and can use the free rule-based suggestions instead. The model must answer in a fixed structure, and every suggestion is then checked against the source text: a quote that isn't in the source is dropped or downgraded, a link marked "stated" must quote a sentence that names both ends, offers and instructions are not treated as claims, and a reversed relationship ("A is the father of B" filed as B father-of A) is turned round. Everything dropped is recorded with the reason. In the public version these checks run in the visitor's browser, using the server's own checking code. The provider can be switched in the app (Anthropic or Google), and spending has a monthly cap — a typical run costs a fraction of a cent.

## Engineering

- **Front end:** a single-file progressive web app (plain JavaScript, no framework, no build step), installable on phone and desktop, working offline. Storage in IndexedDB; PDF text extraction on the device with Mozilla's pdf.js; the map is hand-built SVG with a deterministic force layout.
- **Server:** a zero-dependency Node.js server (standard library only) for sync and AI suggestions, running in Docker on a home server over a private network.
- **Sync:** a three-way merge between devices, so edits made on two devices are combined rather than overwritten.
- **Testing:** Node harnesses for extraction (seven fixed fixtures), QC, sync, AI validation and the service worker, plus Chrome-driven browser checks for storage, PDF import, the map and this public version.

**A bug worth telling.** Release testing on real devices found that an object created on one device could vanish after syncing. The cause was the service worker caching the sync server's answers, so a device could merge against an out-of-date copy and upload it over newer data. The fix had two layers: the service worker never caches sync or AI requests, and every upload states which server version it was based on — the server refuses a stale upload (HTTP 409) and the device syncs again. The fix was verified in a seven-step test across phone, laptop and a server reboot before release.

## What's in this repository

This is the public version of Mind Map: the app's front end in its public mode (`window.MINDMAP_DEMO` in the code), the example map in `seed.js`, two sample articles in `articles.js`, and the AI answer checker in `mm-validate.js` (generated from the server's checking code). Sync is switched off. Nothing you add leaves your browser unless you choose AI suggestions; then the document goes to Anthropic through the relay named in `index.html` (`window.DEMO_AI_URL`), and Anthropic does not train on it. Your map and the example map are kept under their own names in your browser, with no account yet — the app reminds you to install it and download a backup; "Reset" clears the map you are on. The owner's server, the relay's key and any real data are not part of this repository.

All example sources and both sample articles were written for Mind Map, except a short extract from Lord Atkin's 1932 speech in *Donoghue v Stevenson*. The researcher's notes, understanding and stances are fictional sample content; facts in them were checked against published sources in December 2026, and the further-reading entries are real works. pdf.js is © Mozilla, Apache-2.0 (`vendor/pdfjs/LICENSE`). Newsreader and IBM Plex are under the SIL Open Font License (`vendor/fonts/`).

## My role

I built Mind Map so that what I read, and what I work through with different AI and search engines becomes knowledge I can trace back to its source, all in one place. Moreover, I'll be able to branch further and record different objects that interest me from my research, and eliminate mere surface-level reading that usually happens with random search histories on different platforms. I also built this to show the evolution of my knowledge over time.

I conceived it, set its principles and requirements, made the product and design decisions, chose and checked the example map's topics, and host it on a home server I run myself. Testing each release on my own devices is how the sync bug above was caught. The code and visual design were produced by AI assistants, mainly Anthropic's Claude and Meta's Muse, working to my specifications and acceptance tests.
