# Lobby access and Ranked Duel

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

The mode grid renders before the directory arrives. A failed lookup gives a visible availability state, and local practice stays usable. The lobby reads a compact, private, no-store `GET /social/session` on opening, returning from a dialog or regaining tab visibility. A new visitor can view the lobby without creating an account. An authenticated cookie resolves to the current seasonal Duel standing. Queue admission, results and rewards continue to use the existing server handlers. The account dialog clears the prior identity as soon as sign-out succeeds. If session renewal is interrupted it retries initialization and reads the current player again. Authentication and queue mutations are never replayed by that recovery. The portrait observation camera frames the existing animated specimens around the menu.

## Test a real Ranked Duel

1. Open the site in **two separate browser profiles or devices**. Two tabs in one profile share a cookie and identify the same player.
2. On each, choose **Register → Register with Google**, using a different Google account. For an existing MUTANT.IO account use **Sign in → Sign in with Google**. When email verification is configured, registration also offers **Email verification link**. Open that link in the same browser that requested it and set a password.
3. Close the account dialog. Each **Ranked Duel** card now shows that player's actual rank and rating. Leave any multi-member party. An optional display name can be set under **Profile → Edit profile**.
4. Both players select **Ranked Duel → Find ranked duel**. Once the server proposes the match, both choose **Accept match** before the ready check expires. Ranked queue duration measures time already spent waiting.
5. After the countdown, absorbing the opponent's last cell wins the round. At the production 180-second deadline the greater total living mass wins. Equal mass draws the round. Two round wins clinch the series. After three rounds the higher win count wins, and equal counts draw.
6. After the result, choose **Return to lobby → History → Ranked Duel history**. Check the committed rating change and placement progress on both devices. **Rankings** lists eligible placed players. A new account needs ten completed placements before it can appear there.

For Google, register `https://playmutant.io/arena-net/social/google/callback` as the exact redirect URI of the web client. The operator supplies `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` privately in the server environment. The client receives the available actions only. Test-mode Google applications may require both competitors to be listed as test users.

## Verification and rollback

The fresh-account browser scenario uses two independent cookie stores, a controlled identity-provider consent page, the ordinary OAuth callback, PostgreSQL and WebSockets. Two regulation wins produced a 2–0 finish at 100 ms desktop and 200 ms touch-emulated RTT. The two initial ratings of 1000 became 1020 and 980. A single match ID had two rating-history rows. The test also covers the lobby during directory failure, placement progress, the public ladder, direct social navigation and clan availability. Independent email registration and existing-account login use the social browser suite. The controlled provider covers application behavior. Live provider consent and production match settlement require two independently eligible public accounts.

Run `pnpm test:e2e` for the regression suite. Set `LOBBY_RELEASE_DIR=apps/client/dist` after a production build to verify the new lobby and fresh-account match against compiled frontend assets. The release smoke uses two desktop/touch contexts, opens the player services, enters separate AI Practice rooms and checks actual splitting. Set `LOBBY_SCREENSHOTS` to a local output directory for captures and run `pnpm exec tsx tests/deployment/competitive-browser.ts --local`. For an approved public smoke, set `PLAYTEST_BASE_URL` to the HTTPS origin and omit `--local`.

The pre-change deployment is retained under `/opt/mutant-io/releases/7dac7073833103256e819b28468a23d3d67d50ec`. The online checkpoint `/opt/mutant-io/backups/online-20261204T152810Z-tTA7GZ` passed the PostgreSQL catalog and SHA-256 checks. This UI release reads the existing schema. To roll back at a quiet point, preserve current receipts and the environment, restore the previous feature flag values, run the prior release's `activate.sh`, then check public readiness, guest entry and the active image revision. See the [deployment and recovery procedures](deployment.md).
