import { env } from "cloudflare:workers";

// Notes live in Workers KV, never in the Worker's memory: Cloudflare runs many
// copies of this Worker, and the next call may reach a copy that never saw the
// last one (book lesson 17.4). Every copy reads the same KV namespace.

export type Note = { id: string; title: string; body: string; tags: string[]; createdAt: string };
export type NoteSummary = Omit<Note, "body">;

// Whose notes: the verified caller's company and user ID, which the server
// takes from the access token. Every function here needs one, so no note can
// be read or written without saying whose it is.
export type NoteOwner = { orgId: string; userId: string };

// Stored on each KV key, so list_notes can show titles and tags without reading
// every note. KV allows 1,024 bytes of metadata, which 100 characters of title
// and five short tags fit in.
type NoteMetadata = { title: string; tags: string[]; createdAt: string };

// Every key starts with the company and the owner:
//   org:<orgId>:user:<userId>:note:<noteId>
// Listing reads only the caller's prefix, and reading or deleting builds the key
// from the caller's prefix, so another user's notes can't be reached even with
// their note IDs.
function keyPrefix({ orgId, userId }: NoteOwner): string {
	// Better Auth's IDs are letters and digits. Refusing a ":" means an ID can
	// never reach into another prefix.
	if (orgId.includes(":") || userId.includes(":")) throw new Error("Invalid owner ID.");
	return `org:${orgId}:user:${userId}:note:`;
}

// KV lists keys in order, so an ID that starts with the time left until the
// latest possible date sorts the newest note first. 11 base-36 digits, a dash,
// then 8 random hex digits so two notes made in the same millisecond differ.
const MAX_TIME = 8_640_000_000_000_000;
export const NOTE_ID_PATTERN = /^[0-9a-z]{11}-[0-9a-f]{8}$/;

function newNoteId(now: number): string {
	const timeLeft = (MAX_TIME - now).toString(36).padStart(11, "0");
	return `${timeLeft}-${crypto.randomUUID().slice(0, 8)}`;
}

export async function createNote(owner: NoteOwner, title: string, body: string, tags: string[]): Promise<Note> {
	const now = Date.now();
	const note: Note = { id: newNoteId(now), title, body, tags, createdAt: new Date(now).toISOString() };
	const metadata: NoteMetadata = { title, tags, createdAt: note.createdAt };
	await env.NOTES.put(keyPrefix(owner) + note.id, JSON.stringify(note), { metadata });
	return note;
}

export async function getNote(owner: NoteOwner, id: string): Promise<Note | null> {
	const note = await env.NOTES.get<Note>(keyPrefix(owner) + id, "json");
	return note ? { ...note, tags: note.tags ?? [] } : null;
}

// With a tag, the filter runs on one page of keys, so a page can hold fewer
// than `limit` notes even when more match further on. The cursor still moves
// forward, so following nextCursor never skips a note.
export async function listNotes(
	owner: NoteOwner,
	limit: number,
	cursor?: string,
	tag?: string,
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
	const prefix = keyPrefix(owner);
	// The prefix limits the list to this owner's keys whatever cursor is passed.
	const page = await env.NOTES.list<NoteMetadata>({ prefix, limit, cursor });
	const notes = page.keys
		.map((key) => ({
			id: key.name.slice(prefix.length),
			title: key.metadata?.title ?? "(untitled)",
			tags: key.metadata?.tags ?? [],
			createdAt: key.metadata?.createdAt ?? "",
		}))
		.filter((note) => !tag || note.tags.includes(tag));
	return page.list_complete ? { notes } : { notes, nextCursor: page.cursor };
}

// Returns false when the owner has no such note, so the tool can say so.
export async function deleteNote(owner: NoteOwner, id: string): Promise<boolean> {
	const key = keyPrefix(owner) + id;
	if ((await env.NOTES.get(key)) === null) {
		return false;
	}
	await env.NOTES.delete(key);
	return true;
}
