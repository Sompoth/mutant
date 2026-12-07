# Lobby access and Ranked Duel

## Stage 10.1 local preview

Select a game mode in the Observation Field and then use its primary action. **Endless Arena → Quick Play** joins other humans or opens an empty public room. **Practice → Start Practice → Ready to play** starts a separate unrated duel against the server AI. **Play sandbox** opens the local training environment without a connection. Hosts can enable AI in an invited private room.

A local rated 1v1 needs PostgreSQL, two verified accounts and the server flag `RANKED_DUEL_ENABLED=true`. Each player signs in on a separate browser profile, selects **Ranked Duel** and presses **Find Ranked Match**. Each accepts the ready check when the server pairs them. The lobby uses the server's mode flags and the current account's permissions. Season placements, currency, daily missions and the equipped organism use the saved account. Shop opens the catalog and Collection opens owned cosmetics.

This section describes the local Stage 10.1 candidate. The earlier production observations below are dated records. The [lobby upgrade report](../LOBBY_UI_UPGRADE_REPORT.md) contains the release screenshots and local verification.

## What the public lobby was serving

On December 4, 2026 a fresh Chromium session opened the public HTTPS site. The compact lobby displayed Quick Play, the room utilities, sandbox and collection. A Ranked Duel link appeared after the directory request completed. The navigation never rendered disabled modes. A player had to recognize **Field network**, open it and choose **Account** to find sign-in or registration. Its small-screen header showed only an icon. The ranked guest action opened the default profile tab.

The live release marker, server image tag and Caddy image tag were all `7dac7073833103256e819b28468a23d3d67d50ec`. Local HEAD at audit time was `4f3be7a1242dd98cecfc8696b52688922a340b04`. The intervening commit changed verification and reporting. The local and running image IDs matched, as did the public HTML and both entry assets against the edge filesystem.

| Public file          | SHA-256                                                            |
| -------------------- | ------------------------------------------------------------------ |
| HTML entry           | `963086eea88e1b54c07367086ba29efb0bc540c7aba1f218f111a3dc155f7850` |
| `index-DPHD1AnC.js`  | `956589ee82003d69bb819e9c08b343956ab78f37d2cb403cbf106082ce72d373` |
| `index-CkCdU9O_.css` | `bd2bd24741d4d30744a007c0dab93aa5f561bd2734f9a24b01256932a27e8a88` |

HTML had an ETag and Last-Modified but no explicit cache lifetime. Hashed assets carried a one-year immutable policy. The new edge configuration explicitly revalidates `/` and `/index.html` so returning browsers discover each new entry bundle.

At audit time the public server reported schema 11, zero verified accounts and zero completed rated Duels. Ranked Duel and AI Practice were enabled. Duo, Survival, public Team Wars and clans were disabled. Neither Google nor email was configured. Registration was unreachable for a new public player even after finding the old menu.

## Implementation and entry points

| Player action        | Lobby entry                    | Source of availability or data                                                             |
| -------------------- | ------------------------------ | ------------------------------------------------------------------------------------------ |
| Casual multiplayer   | Endless Arena or Quick Play    | Existing public Colyseus room and admission                                                |
| Rated human 1v1      | Ranked Duel                    | Server directory queue flag, then verified session and server eligibility                  |
| Duo and Survival     | Duo Battle or Ranked Survival  | Independent server queue flags. Direct development previews say Unrated preview            |
| Team Wars            | Team Wars                      | Development preview only. Public clients see Coming Soon                                   |
| AI or local training | Practice or Play sandbox       | Advertised server AI Duel and separately labeled local sandbox                             |
| Private play         | Private Rooms → Create or Join | Existing private reservations, password and invitation rules                               |
| Account              | Sign in or Register            | Existing email and Google handlers, provider configuration, session cookies                |
| Player data          | Profile, Friends, Party, Clans | Existing field network opens the selected section. Clans shows its server availability     |
| Season and inventory | Rankings, History, Collection  | Existing ranked standings, casual life history, competitive history and durable collection |

The account implementation includes verified identities, profiles, friends and blocks, groups, private invitations, spectating and history. The competitive implementation includes room lifecycle and cleanup, human Duel and AI practice, queues and seasonal ratings, Duo teams and Team Wars objectives, and Survival placement. The executable suites cover enabled and preview modes independently. [Social handlers](../apps/server/src/social/http.ts) · [Match lifecycle](../apps/server/src/match-lifecycle.ts) · [Matchmaking](../apps/server/src/ranked/queue.ts) · [Team rules](stage-9-4.md) · [Survival](stage-9-5.md)

The mode grid renders before the directory arrives. A failed lookup gives a visible availability state, and local practice stays usable. The lobby reads a compact, private, no-store `GET /social/session` on opening, returning from a dialog or regaining tab visibility. A new visitor can view the lobby without creating an account. An authenticated cookie resolves to the current seasonal Duel standing. Queue admission, results and rewards continue to use the existing server handlers. The account dialog clears the prior identity as soon as sign-out succeeds. If session renewal is interrupted it retries initialization and reads the current player again. Authentication and queue mutations are never replayed by that recovery. The portrait observation camera frames the existing animated specimens around the menu.

## Test a real Ranked Duel

1. Open the site in **two separate browser profiles or devices**. Two tabs in one profile share a cookie and identify the same player.
2. On each, choose **Register → Register with Google**, using a different Google account. To keep an existing guest's progress, register in the same browser profile that played as that guest. For an existing MUTANT.IO account use **Sign in → Sign in with Google**. When email verification is configured, registration also offers **Email verification link**. Open that link in the same browser that requested it and set a password.
3. Close the account dialog. Each **Ranked Duel** card shows that player's rank and rating. Use two players who are eligible to meet. The ranked matcher excludes in-game friends and blocked pairs. Each player must leave any active arena and multi-member party. An optional display name can be set under **Profile → Edit profile**.
4. Both players select **Ranked Duel → Find ranked duel**. Once the server proposes the match, both choose **Accept match** before the ready check expires. Ranked queue duration measures time already spent waiting.
5. After the countdown, absorbing the opponent's last cell wins the round. At the production 180-second deadline the greater total living mass wins. Equal mass draws the round. Two round wins clinch the series. After three rounds the higher win count wins, and equal counts draw.
6. After the result, choose **Return to lobby → History → Ranked Duel history**. Check the committed rating change and placement progress on both devices. **Rankings** lists eligible placed players. A new account needs ten completed placements before it can appear there.
7. To check persistent login, quit the browser completely and reopen the same ordinary profile without signing out. Open **My account** and **History → Ranked Duel history** again.

For Google, register `https://playmutant.io/arena-net/social/google/callback` as the exact redirect URI of the web client. The operator supplies `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` privately in the server environment. The client receives the available actions only. Test-mode Google applications may require both competitors to be listed as test users.

## Verification and rollback

The fresh-account browser scenario uses two independent cookie stores, a controlled identity-provider consent page, the ordinary OAuth callback, PostgreSQL and WebSockets. Two regulation wins produced a 2–0 finish at 100 ms desktop and 200 ms touch-emulated RTT. The two initial ratings of 1000 became 1020 and 980. A single match ID had two rating-history rows. The test also covers the lobby during directory failure, placement progress, the public ladder, direct social navigation and clan availability. Independent email registration and existing-account login use the social browser suite. The controlled provider covers application behavior. Live provider consent and production match settlement require two independently eligible public accounts.

Run `pnpm test:e2e` for the regression suite. Set `LOBBY_RELEASE_DIR=apps/client/dist` after a production build to verify the new lobby and fresh-account match against compiled frontend assets. The release smoke uses two desktop/touch contexts, opens the player services, enters separate AI Practice rooms and checks actual splitting. Set `LOBBY_SCREENSHOTS` to a local output directory for captures and run `pnpm exec tsx tests/deployment/competitive-browser.ts --local`. For an approved public smoke, set `PLAYTEST_BASE_URL` to the HTTPS origin and omit `--local`.

The pre-change deployment is retained under `/opt/mutant-io/releases/7dac7073833103256e819b28468a23d3d67d50ec`. The online checkpoint `/opt/mutant-io/backups/online-20261204T152810Z-tTA7GZ` passed the PostgreSQL catalog and SHA-256 checks. This UI release reads the existing schema. To roll back at a quiet point, preserve current receipts and the environment, restore the previous feature flag values, run the prior release's `activate.sh`, then check public readiness, guest entry and the active image revision. See the [deployment and recovery procedures](deployment.md).

## Approved public release

On December 4, 2026, the existing Hetzner host activated revision `e4835974a049438755ede72756773e6b8583fbba` after operator approval. Clans and Google sign-in are enabled. Email delivery is disabled. The server still advertises Ranked Duel and AI Practice, with Duo Battle, Ranked Survival and Team Wars closed to public matchmaking. The coordinated database and receipt checkpoint is `/opt/mutant-io/backups/20261204T160713Z-Ubal1S`. Both archives passed checksum verification. The previous release is available for rollback.

The public HTML, main JavaScript and CSS matched the final Linux image byte-for-byte. HTML returned `Cache-Control: no-cache`, and the two hashed assets returned a one-year immutable policy. Both readiness endpoints returned HTTP 200.

Two independent Chromium browsers opened the public guest lobby, player profile, friends, parties, Clans, collection, match history, leaderboard and Ranked Duel sign-in requirement. The desktop session followed the real Google login redirect to its email-or-phone screen. Both browsers entered separate, explicitly labeled AI Practice rooms, started a round and split. They reported zero page errors. Their F3 readings were 32 FPS / 515 ms RTT and 37 FPS / 424 ms RTT. These single readings describe the two verification clients.

Three further public browser contexts on desktop Chromium 159 and touch-emulated WebKit 27.2 verified profile visibility, a friend request and acceptance, ready party seats in the same private room, spectator restrictions, private match history and a zero private reward delta. All three temporary test profiles were retired. The run recorded zero uncaught errors. WebKit reported two caught SDK WebSocket constructor probes.

[Public desktop capture](screenshots/lobby-desktop.png) · [Public mobile capture](screenshots/lobby-mobile.png)

Two independent Endless Arena guests then connected over public WSS. The server acknowledged Reveal Dust, reduced stock from one to zero and restored the same owner after reconnection. Over the 9.74-second sample the clients received 30.07 server ticks and 20.01 state frames per second. The final edge and server image IDs matched the locally built Linux images and both containers reported healthy with zero restarts.

Formatting, lint, strict TypeScript, client/server production builds, local Linux image builds and Caddy validation passed. Vitest passed all 515 tests across 49 files. The full Chromium/WebKit matrix initially passed 95 cases, failed three and skipped the desktop-mouse-only case on touch. The corrected account recovery and social navigation passed on rerun. The mobile audio case passed twice in isolation after an initial audio-level failure and a development canvas startup failure on the first rerun. All 98 applicable cases passed across these runs. A further production-bundle check finished both rated series. Its touch browser exceeded the five-second leaderboard assertion on one run and passed the entire case in isolation, including sign-out recovery and Google re-entry. These timings describe local verification and do not establish production latency guarantees.

On the compiled release, two-client mouse-contact and split-attack tests exercised 20, 50, 100, 200, 350 and 500 ms RTT with jitter and packet loss and zero server rewind. All twelve cases produced exactly one host absorption and one browser receipt. An additional three-minute private-room hunt on production found no eligible AI target and produced no capture evidence.

## Google account verification

The staged Google client ID and secret were present, and the canonical origin and callback matched the approved public URLs. The host environment had mode 0600. The game server was recreated on the same image with zero connected humans, active rooms or queued players. All three settings in the replacement matched the environment file. The database and Caddy retained their original containers. All three services reported healthy. Chromium and touch WebKit opened the exact public homepage, saw the seven modes and both account entry points, and retained them after ordinary reload. Desktop keyboard navigation also opened Ranked Duel.

Two distinct real Google subjects completed sign-in on the public service. Each linked to a guest profile created before verification and had an authenticated server session valid for more than a day. Both passed the existing server-side Ranked Duel account eligibility check. These checks returned aggregate counts only. A separate public Chromium process saved a temporary guest's profile, quit completely and reopened the same browser profile. The game recovered the same handle and session. The live cookie was Secure, HttpOnly and SameSite=Lax with 30 days remaining. The test retired its own unregistered guest after verification.

A separate persistent-profile regression ran on desktop and touch Chromium using compiled frontend assets, a controlled provider consent page and isolated PostgreSQL. A guest saved a handle, earned coins, bought and equipped Tidal Ink, and registered through the lobby. After the entire browser process exited and reopened the same disk profile, the original account, balance, inventory, profile and enabled ranked queue control were intact. The two independent rated-browser runs at 100 ms and 200 ms RTT each completed a 2–0 series with ratings of 1020 and 980. All six cases in this verification run passed.

At 8:52 a.m. Pacific the operator deferred the live rated match. Production had zero queue entries, completed Duels and corresponding rating-history rows at the last check. Public Google consent, both guest upgrades and account eligibility were verified. The independent browser series supplied the results and history evidence for the compiled release. A touch WebKit reload produced one transient fetch error in an additional public check. Its initial check and isolated rerun both passed, including the settled online indicator.

The serial verification run passed all 515 Vitest cases in 49 files. During earlier parallel runs two PostgreSQL social fixtures exceeded their five-second timeouts, and the Survival disconnect fixture once observed the exit before its placement assertion matched. Each passed in the complete serial run. Strict type checking, lint and formatting passed.
