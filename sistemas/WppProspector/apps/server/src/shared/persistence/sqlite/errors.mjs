export class SqliteUnavailableError extends Error {
    constructor(message, options){
        super(message, options);
        this.name = "SqliteUnavailableError";
    }
}
export class DatabaseOpenError extends Error {
    constructor(message, options){
        super(message, options);
        this.name = "DatabaseOpenError";
    }
}
export class MigrationError extends Error {
    constructor(message, options){
        super(message, options);
        this.name = "MigrationError";
    }
}
