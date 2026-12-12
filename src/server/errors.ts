// The server's expected failures: a stable code the page may branch on, and a message a person can act on.

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}
