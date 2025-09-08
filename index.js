// index.js
require('dotenv').config();
const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');

const {
  ChimeSDKMeetingsClient,
  CreateMeetingCommand,
  CreateAttendeeCommand
} = require('@aws-sdk/client-chime-sdk-meetings');

const app = express();
app.use(cors());
app.use(bodyParser.json());

const PORT = process.env.PORT || 3000;
const AWS_REGION = process.env.AWS_CHIME_REGION;
const AWS_KEY = process.env.AWS_CHIME_KEY;
const AWS_SECRET = process.env.AWS_CHIME_SECRET;

if (!AWS_REGION || !AWS_KEY || !AWS_SECRET) {
  console.error('Missing AWS Chime environment variables. See README.');
  process.exit(1);
}

// Create Chime Meetings client
const chimeClient = new ChimeSDKMeetingsClient({
  region: AWS_REGION,
  credentials: {
    accessKeyId: AWS_KEY,
    secretAccessKey: AWS_SECRET
  }
});

// In-memory meeting cache (for local dev/reuse). Not persistent!
const meetingCache = {};

/**
 * POST /meetings
 * Body: { title?: string }
 * Response: { Meeting }
 */
app.post('/meetings', async (req, res) => {
  const { title } = req.body || {};
  const externalId = title || `meeting-${uuidv4().slice(0, 8)}`;

  try {
    // CreateMeeting requires a ClientRequestToken for idempotency
    const cmd = new CreateMeetingCommand({
      ClientRequestToken: uuidv4(),
      ExternalMeetingId: externalId,
      MediaRegion: AWS_REGION
    });

    const result = await chimeClient.send(cmd);
    const meeting = result.Meeting;
    // cache locally
    meetingCache[meeting.MeetingId] = meeting;

    return res.json({ Meeting: meeting });
  } catch (err) {
    console.error('CreateMeeting error:', err);
    return res.status(500).json({ error: err.message || 'CreateMeeting failed' });
  }
});

/**
 * POST /meetings/:meetingId/attendees
 * Body: { name?: string }
 * Response: { Attendee }
 */
app.post('/meetings/:meetingId/attendees', async (req, res) => {
  const { meetingId } = req.params;
  const { name } = req.body || {};
  if (!meetingId) return res.status(400).json({ error: 'meetingId required' });

  try {
    const cmd = new CreateAttendeeCommand({
      MeetingId: meetingId,
      ExternalUserId: name || `user-${uuidv4().slice(0, 8)}`
    });
    const result = await chimeClient.send(cmd);
    return res.json({ Attendee: result.Attendee });
  } catch (err) {
    console.error('CreateAttendee error:', err);
    return res.status(500).json({ error: err.message || 'CreateAttendee failed' });
  }
});

/**
 * Compatibility endpoints (some frontends expect /create and /join)
 *
 * POST /create   -> creates meeting (returns Meeting)
 * POST /join     -> body: { meetingId?, name? } -> if meetingId provided, create attendee
 */
app.post('/create', async (req, res) => {
  // delegate to /meetings
  req.body = { title: req.body?.title || req.body?.meetingTitle || undefined };
  return app._router.handle(req, res, () => {}, '/meetings', 'POST');
});

app.post('/join', async (req, res) => {
  const meetingId = req.body?.meetingId;
  const name = req.body?.name || req.body?.attendeeName || 'guest';

  try {
    let meeting;
    if (!meetingId) {
      // create a new meeting then attendee
      const createRes = await chimeClient.send(new CreateMeetingCommand({
        ClientRequestToken: uuidv4(),
        ExternalMeetingId: `meeting-${uuidv4().slice(0, 8)}`,
        MediaRegion: AWS_REGION
      }));
      meeting = createRes.Meeting;
    } else {
      meeting = meetingCache[meetingId];
      // fallback: we can return 404 if not found; for dev we just rely on meetingId existence
      if (!meeting) {
        // Not found in cache, still allow attendee creation attempt (server may validate)
        // but CreateAttendee will fail if meeting doesn't exist in Chime account
      }
    }

    // create attendee
    const createAttCmd = new CreateAttendeeCommand({
      MeetingId: meeting ? meeting.MeetingId : meetingId,
      ExternalUserId: name
    });
    const attendeeResp = await chimeClient.send(createAttCmd);

    return res.json({ Meeting: meeting, Attendee: attendeeResp.Attendee });
  } catch (err) {
    console.error('/join error:', err);
    return res.status(500).json({ error: err.message || 'join failed' });
  }
});

app.get('/', (req, res) => res.send('Chime local server running.'));

app.listen(PORT, () => {
  console.log(`Chime local server listening on http://localhost:${PORT}`);
});
