# Third-party notices

agent-setup's own code is MIT (`LICENSE`). The outside work below is carried in the bundle or committed here. Each copyright line is copied from the work's own licence file.

| Name | Source | Licence | Copyright |
|---|---|---|---|
| mattpocock-skills | github:sieener/mattpocock-skills, a fork of github:mattpocock/skills | MIT | Copyright (c) 2026 Matt Pocock |
| addyosmani-agent-skills | github:sieener/addyosmani-agent-skills, a fork of github:addyosmani/agent-skills | MIT | Copyright (c) 2025 Addy Osmani |
| obra-superpowers | github:sieener/obra-superpowers, a fork of github:obra/superpowers | MIT | Copyright (c) 2025 Jesse Vincent |
| addyosmani-clarity | github:sieener/addyosmani-clarity, a fork of github:addyosmani/clarity | MIT | Copyright (c) 2026 Addy Osmani |
| addyosmani-pattern-dev | github:sieener/addyosmani-pattern-dev, a fork of github:PatternsDev/skills | MIT | Copyright (c) 2026 patterns.dev |
| cathrynlavery-diagram-design | github:sieener/cathrynlavery-diagram-design, a fork of github:cathrynlavery/diagram-design | MIT | Copyright (c) 2025 Cathryn Lavery |
| tt-a1i-archify | github:sieener/tt-a1i-archify, a fork of github:tt-a1i/archify | Apache-2.0 | Copyright (c) 2026 tt-a1i (Archify); Copyright (c) 2025 Cocoon AI |
| poteto-pstack | github:sieener/poteto-pstack, extracted from github:cursor/plugins (`pstack/`) | MIT | Copyright (c) 2026 Lauren Tan |
| affaan-m-onboard | `plugins/affaan-m-onboard/` in this repo, adapted from [affaan-m/ECC](https://github.com/affaan-m/ECC) | MIT | Copyright (c) 2026 Affaan Mustafa |
| smol-toml 1.9.1 | github:squirrelchat/smol-toml, in `vendor/smol-toml/` | BSD-3-Clause | Copyright (c) Squirrel Chat et al., All rights reserved. |

## Notes

- The eight suites in the first block are not stored here. `plugin approve` and CI fetch each at a recorded commit, and each bundle carries its licence file with its skills.
- addyosmani-pattern-dev: upstream has no licence file, but each of its skills says MIT in its header. The fork adds a `LICENSE` that credits patterns.dev.
- tt-a1i-archify: the Apache-2.0 text in its `LICENSE` has no copyright line of its own. The lines above are from its `NOTICE` and `LICENSE-MIT`. The Cocoon AI line covers the code archify started from, released under MIT before the move to Apache-2.0.
- affaan-m-onboard: the licence file in `plugins/affaan-m-onboard/` is copied unchanged and names Affaan Mustafa.
- smol-toml is committed unmodified, with its licence in `vendor/smol-toml/LICENSE`.
- web-clipper: its one outside file, `skills/web-clipper/templates/row.json`, comes from obsidianmd/obsidian-clipper (MIT, Copyright (c) 2024 Obsidian). This file arrives inside web-clipper, credited in that plugin's own notices.
