Online Bidding App
An online bidding application that allows sellers to list products for auction and buyers to place competitive bids. Users can browse available products, view current bids, and participate in auctions. The highest bidder wins when the auction ends.

## Run the tests

Install the server dependencies with `npm ci --prefix server`. Start a local MongoDB replica set on port 27854 and wait for a primary. To use another local replica set, set `TEST_MONGO_PORT` to its port in the terminal.

Run `npm test` from the project root or the server folder. The suite starts its own API and creates disposable databases. Allow one to two minutes. Keep MongoDB running until the test summary appears.

## Signup verification and Gmail notifications

For password recovery, choose **Sign in → Forgot password?** and request a code for the registered email. The eight-digit reset code expires after ten minutes or five incorrect attempts. Requesting a new code replaces the old one after a one-minute cooldown. A successful reset signs out all sessions, sends a confirmation email and requires a fresh sign-in. Suspended accounts cannot reset their password.

1. In [Google Cloud](https://console.cloud.google.com/apis/library/gmail.googleapis.com), enable the Gmail API. Configure Google Auth Platform with the Lotline name, support email and intended audience. For testing, include the sender and profile test accounts.
2. Create a [Web application OAuth client](https://console.cloud.google.com/auth/clients). Register the exact redirect URI with your site origin followed by `/api/auth/google/callback`. The production URI is `https://lotline-production-1b998b3f.up.railway.app/api/auth/google/callback`.
3. Configure `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` on the server. Use the existing stable `SESSION_SECRET`. Never put these secrets in Vite settings or source control.
4. For initial provisioning only, you can supply a matching verified `GMAIL_SENDER` and `GMAIL_REFRESH_TOKEN` with openid, email and gmail.send scopes before deployment. Otherwise, in **Admin dashboard → Overview → Outgoing email**, choose **Connect Gmail**. Authorize a dedicated sender with permission to send email. Reconnect if credentials are revoked or the session secret changes. Complete any Google verification required for public use.
5. Verify delivery with a controlled mailbox before opening signup. Existing users keep password sign-in. With no sender configured, signup is unavailable and moderation emails remain queued for up to seven days.

New users choose **Sign in → Sign up with Google**, select their Google account and set a Lotline password. The server uses the verified Google email and imports the name when available. Signup requests basic profile and email access only. Enter the six-digit code in the same browser within ten minutes. Five wrong attempts or a new code invalidate it. Verification creates the account immediately. Existing accounts still use email and password for sign-in.

Listing approval emails go to the seller. Suspension and reinstatement emails go to the affected account. Internal review notes stay private. The automated integration tests use an isolated simulated Google service and local mailbox. They never send real mail.
