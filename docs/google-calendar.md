# Google Calendar on CloudPhone

DumbTalk can display events from one or more Google Calendars. It reads Google’s private iCal feed on the DumbTalk server; the private feed URL is never sent to the CloudPhone page.

## Set up the private feed

1. In Google Calendar on a computer, open **Settings** and select the calendar under **Settings for my calendars**.
2. Find **Secret address in iCal format** and copy it. Do not share or publish this URL: anyone who has it can read that calendar.
3. On the VPS, add this line to `/root/dumbtalk/.env`:

   ```dotenv
   GOOGLE_CALENDAR_ICS_URLS=https://calendar.google.com/calendar/ical/REPLACE_WITH_PRIVATE_FEED/basic.ics
   ```

   For multiple calendars, put the URLs on one line separated by commas.

4. Rebuild and restart DumbTalk using the same Compose files and local image overlay used for the current installation. The updated `compose.yaml` passes the variable into the server container.
5. In DumbTalk, open **Menu → Calendar**. Use **Refresh** to fetch the latest events.

The calendar is read-only. DumbTalk refreshes the private feeds every five minutes and shows events from the last 30 days through the next 12 months. Recurring daily, weekly, monthly, and yearly events are expanded for that range. The view uses Stockholm time.

Keep `.env` private (for example, file mode `600`). Never paste a real private iCal URL into GitHub, a screenshot, or a public issue.
