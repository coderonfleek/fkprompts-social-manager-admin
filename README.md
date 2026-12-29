# Social manager

The page for reviewing, approving and scheduling posts. It holds no posts and no keys. After you sign
in with a GitHub token, it reads and writes your private posts repository straight from the browser.

Generated posts go out on schedule unless you **Reject** them. Posts you write, and generated ones with a warning,
wait for approval. **Approve all** covers every post that needs approval. It shows the count and any warnings first, leaves out
posts that can't go out as they are, and saves everything in one commit or not at all.

## Token
Use a fine-grained token limited to the one private repository, with **Contents: read and write**.
It's kept in the browser and sent only to `api.github.com`. "Keep me signed in" stores it for every
page on the same web address, so use it only on your own device and publish only pages you trust there.

## Run it locally
```bash
python3 -m http.server 8080 --bind 127.0.0.1
```
Open <http://localhost:8080>. The local and hosted pages use the same private repository, so a change
made in one shows in the other within a minute, or straight away with **Refresh**.

## Tests
```bash
node --test tests/*.test.mjs
```

Fonts: Hanken Grotesk and JetBrains Mono, both under the SIL Open Font License.
