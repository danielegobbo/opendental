export class TaskError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'TaskError';
    this.status = status;
  }
}
