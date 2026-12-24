import { Router } from "express";
import { authenticate } from "../auth.js";
import { AppError, conflict, notFound } from "../errors.js";
import { createDerangement } from "../matching.js";
import { exchangeSchema, idParamSchema, invitationParamSchema, parse } from "../validation.js";

async function withTransaction(pool, action) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await action(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      console.error("Failed to roll back exchange transaction", rollbackError);
    }
    throw error;
  } finally {
    client.release();
  }
}

async function deliverInvitations(pool, emailService, exchange, organizerName, invitees) {
  let nextInvitee = 0;
  let sent = 0;
  let failed = 0;
  const deliverNext = async () => {
    while (nextInvitee < invitees.length) {
      const invitee = invitees[nextInvitee];
      nextInvitee += 1;
      try {
        await emailService.sendExchangeInvitation({
          to: invitee.invitee_email,
          inviteeName: invitee.invitee_name,
          organizerName,
          exchangeName: exchange.name,
          budget: exchange.budget,
          date: exchange.exchange_date,
        });
        await pool.query(
          "UPDATE exchange_invitations SET email_sent_at = now() WHERE id = $1",
          [invitee.id],
        );
        sent += 1;
      } catch (error) {
        failed += 1;
        console.error("Could not deliver exchange invitation", {
          invitationId: invitee.id,
          code: error.code ?? "EMAIL_DELIVERY_FAILED",
        });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(5, invitees.length) }, deliverNext));
  return { sent, failed };
}

export function createExchangesRouter(pool, secret, emailService) {
  const router = Router();
  router.use(authenticate(pool, secret));

  router.get("/invitations", async (request, response) => {
    const { rows } = await pool.query(
      `SELECT i.id, i.invitee_name, i.created_at,
              e.id AS exchange_id, e.name AS exchange_name, e.budget, e.exchange_date
       FROM exchange_invitations i
       JOIN exchanges e ON e.id = i.exchange_id
       WHERE lower(i.invitee_email) = $1
         AND i.accepted_at IS NULL
         AND e.status = 'open'
       ORDER BY i.created_at DESC`,
      [request.user.email],
    );
    response.json({ invitations: rows });
  });

  router.get("/", async (request, response) => {
    const { rows } = await pool.query(
      `SELECT e.id, e.name, e.budget, e.exchange_date, e.status, e.created_at,
              CASE WHEN e.created_by = $1 THEN 'organizer'
                   WHEN EXISTS (
                     SELECT 1 FROM exchange_members mine
                     WHERE mine.exchange_id = e.id AND mine.user_id = $1
                   ) THEN 'member'
                   ELSE 'invited'
              END AS relationship
       FROM exchanges e
       WHERE e.created_by = $1
          OR EXISTS (
            SELECT 1 FROM exchange_members mine
            WHERE mine.exchange_id = e.id AND mine.user_id = $1
          )
          OR EXISTS (
            SELECT 1 FROM exchange_invitations invitation
            WHERE invitation.exchange_id = e.id
              AND lower(invitation.invitee_email) = $2
          )
       ORDER BY e.created_at DESC`,
      [request.user.id, request.user.email],
    );
    response.json({ exchanges: rows });
  });

  router.post("/", async (request, response) => {
    const input = parse(exchangeSchema, request.body);
    if (input.invitees.some(invitee => invitee.email === request.user.email)) {
      throw new AppError(400, "INVALID_INVITEE", "You are already included as the organizer");
    }

    const exchange = await withTransaction(pool, async client => {
      const { rows } = await client.query(
        `INSERT INTO exchanges (name, budget, exchange_date, created_by)
         VALUES ($1, $2, $3, $4)
         RETURNING id, name, budget, exchange_date, status, created_at`,
        [input.name, input.budget, input.date, request.user.id],
      );
      const created = rows[0];
      await client.query(
        `INSERT INTO exchange_members (exchange_id, user_id, display_name)
         VALUES ($1, $2, $3)`,
        [created.id, request.user.id, request.user.name],
      );
      const { rows: invitations } = await client.query(
        `INSERT INTO exchange_invitations (exchange_id, invitee_name, invitee_email)
         SELECT $1, invitee_name, invitee_email
         FROM unnest($2::text[], $3::text[]) AS invitees(invitee_name, invitee_email)
         RETURNING id, invitee_name, invitee_email`,
        [
          created.id,
          input.invitees.map(invitee => invitee.name),
          input.invitees.map(invitee => invitee.email),
        ],
      );
      return { exchange: created, invitations };
    });

    const invitationDelivery = await deliverInvitations(
      pool,
      emailService,
      exchange.exchange,
      request.user.name,
      exchange.invitations,
    );
    response.status(201).json({ exchange: exchange.exchange, invitationDelivery });
  });

  router.post("/:id/join", async (request, response) => {
    const { id } = parse(idParamSchema, request.params);
    const member = await withTransaction(pool, async client => {
      const { rows: exchanges } = await client.query(
        "SELECT id, status FROM exchanges WHERE id = $1 FOR UPDATE",
        [id],
      );
      if (!exchanges[0]) {
        throw notFound("Exchange not found");
      }
      if (exchanges[0].status !== "open") {
        throw conflict("This exchange is no longer accepting members", "EXCHANGE_CLOSED");
      }

      const { rows: invitations } = await client.query(
        `SELECT id, invitee_name, accepted_by
         FROM exchange_invitations
         WHERE exchange_id = $1 AND lower(invitee_email) = $2
         FOR UPDATE`,
        [id, request.user.email],
      );
      const invitation = invitations[0];
      if (!invitation) {
        throw new AppError(403, "INVITATION_REQUIRED", "You do not have an invitation to this exchange");
      }
      if (invitation.accepted_by && invitation.accepted_by !== request.user.id) {
        throw conflict("This invitation has already been accepted");
      }

      await client.query(
        `INSERT INTO exchange_members (exchange_id, user_id, display_name)
         VALUES ($1, $2, $3)
         ON CONFLICT (exchange_id, user_id) DO NOTHING`,
        [id, request.user.id, invitation.invitee_name],
      );
      await client.query(
        `UPDATE exchange_invitations
         SET accepted_by = $2, accepted_at = COALESCE(accepted_at, now())
         WHERE id = $1`,
        [invitation.id, request.user.id],
      );
      return { exchangeId: id, displayName: invitation.invitee_name, accepted: true };
    });
    response.json({ member });
  });

  router.post("/:id/invitations/:invitationId/resend", async (request, response) => {
    const { id, invitationId } = parse(invitationParamSchema, request.params);
    const { rows } = await pool.query(
      `SELECT invitation.id, invitation.invitee_name, invitation.invitee_email,
              invitation.accepted_at, exchange.name AS exchange_name,
              exchange.budget, exchange.exchange_date, organizer.name AS organizer_name
       FROM exchange_invitations invitation
       JOIN exchanges exchange ON exchange.id = invitation.exchange_id
       JOIN users organizer ON organizer.id = exchange.created_by
       WHERE invitation.id = $1 AND invitation.exchange_id = $2
         AND exchange.created_by = $3`,
      [invitationId, id, request.user.id],
    );
    const invitation = rows[0];
    if (!invitation) {
      throw notFound("Invitation not found");
    }
    if (invitation.accepted_at) {
      throw conflict("This invitation has already been accepted", "INVITATION_ACCEPTED");
    }
    await emailService.sendExchangeInvitation({
      to: invitation.invitee_email,
      inviteeName: invitation.invitee_name,
      organizerName: invitation.organizer_name,
      exchangeName: invitation.exchange_name,
      budget: invitation.budget,
      date: invitation.exchange_date,
    });
    await pool.query(
      "UPDATE exchange_invitations SET email_sent_at = now() WHERE id = $1",
      [invitation.id],
    );
    response.json({ sent: true });
  });

  router.get("/:id/assignment", async (request, response) => {
    const { id } = parse(idParamSchema, request.params);
    const { rows: exchanges } = await pool.query(
      "SELECT id, status FROM exchanges WHERE id = $1",
      [id],
    );
    if (!exchanges[0]) {
      throw notFound("Exchange not found");
    }
    if (exchanges[0].status !== "matched") {
      throw conflict("The organizer has not drawn this exchange yet", "MATCH_NOT_READY");
    }
    const { rows } = await pool.query(
      `SELECT recipient.user_id AS id, recipient.display_name AS name
       FROM exchange_assignments assignment
       JOIN exchange_members recipient
         ON recipient.exchange_id = assignment.exchange_id
        AND recipient.user_id = assignment.recipient_user_id
       WHERE assignment.exchange_id = $1 AND assignment.giver_user_id = $2`,
      [id, request.user.id],
    );
    if (!rows[0]) {
      throw new AppError(403, "MEMBERSHIP_REQUIRED", "You are not a member of this exchange");
    }
    response.json({ assignment: { recipient: rows[0] } });
  });

  router.post("/:id/match", async (request, response) => {
    const { id } = parse(idParamSchema, request.params);
    const result = await withTransaction(pool, async client => {
      const { rows: exchanges } = await client.query(
        "SELECT id, created_by, status FROM exchanges WHERE id = $1 FOR UPDATE",
        [id],
      );
      const exchange = exchanges[0];
      if (!exchange) {
        throw notFound("Exchange not found");
      }
      if (exchange.created_by !== request.user.id) {
        throw new AppError(403, "ORGANIZER_REQUIRED", "Only the organizer can draw this exchange");
      }
      if (exchange.status !== "open") {
        throw conflict("This exchange has already been drawn", "ALREADY_MATCHED");
      }

      const { rows: pending } = await client.query(
        `SELECT count(*)::integer AS count
         FROM exchange_invitations
         WHERE exchange_id = $1 AND accepted_at IS NULL`,
        [id],
      );
      if (pending[0].count > 0) {
        throw conflict("All invitees must join before the draw", "INVITATIONS_PENDING");
      }

      const { rows: members } = await client.query(
        `SELECT user_id
         FROM exchange_members
         WHERE exchange_id = $1
         ORDER BY user_id
         FOR UPDATE`,
        [id],
      );
      const participantIds = members.map(member => member.user_id);
      if (participantIds.length < 2) {
        throw conflict("At least two members are required to draw", "NOT_ENOUGH_MEMBERS");
      }

      const assignments = createDerangement(participantIds);
      await client.query(
        `INSERT INTO exchange_assignments (exchange_id, giver_user_id, recipient_user_id)
         SELECT $1, giver_id, recipient_id
         FROM unnest($2::uuid[], $3::uuid[]) AS pairs(giver_id, recipient_id)`,
        [
          id,
          assignments.map(assignment => assignment.giverId),
          assignments.map(assignment => assignment.recipientId),
        ],
      );
      await client.query("UPDATE exchanges SET status = 'matched' WHERE id = $1", [id]);
      return { status: "matched", participantCount: assignments.length };
    });
    response.json({ result });
  });

  router.get("/:id", async (request, response) => {
    const { id } = parse(idParamSchema, request.params);
    const { rows: exchanges } = await pool.query(
      `SELECT e.id, e.name, e.budget, e.exchange_date, e.status, e.created_at,
              organizer.id AS organizer_id, organizer.name AS organizer_name
       FROM exchanges e
       JOIN users organizer ON organizer.id = e.created_by
       WHERE e.id = $1`,
      [id],
    );
    const exchange = exchanges[0];
    if (!exchange) {
      throw notFound("Exchange not found");
    }

    const { rows: access } = await pool.query(
      `SELECT EXISTS (
         SELECT 1 FROM exchange_members
         WHERE exchange_id = $1 AND user_id = $2
       ) OR EXISTS (
         SELECT 1 FROM exchange_invitations
         WHERE exchange_id = $1 AND lower(invitee_email) = $3
       ) AS allowed`,
      [id, request.user.id, request.user.email],
    );
    if (!access[0].allowed) {
      throw new AppError(403, "MEMBERSHIP_REQUIRED", "You are not invited to this exchange");
    }

    const { rows: members } = await pool.query(
      `SELECT user_id AS id, display_name AS name, accepted_at,
              user_id = $2 AS is_organizer
       FROM exchange_members
       WHERE exchange_id = $1
       ORDER BY accepted_at, display_name`,
      [id, exchange.organizer_id],
    );
    const { rows: invitations } = await pool.query(
      `SELECT id, invitee_name AS name, accepted_at, email_sent_at
       FROM exchange_invitations
       WHERE exchange_id = $1
       ORDER BY created_at`,
      [id],
    );
    response.json({ exchange, members, invitations });
  });

  return router;
}
