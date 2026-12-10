import { AppError } from '../../shared/errors.js';

/**
 * Afirma que a linha retornada pelo banco existe (insert/update com .returning()).
 * Com noUncheckedIndexedAccess o destructuring devolve T | undefined; um insert
 * que não retorna linha é erro interno, nunca fluxo normal.
 */
export function must<T>(row: T | undefined, message = 'Operação no banco não retornou a linha esperada.'): T {
  if (row === undefined) throw new AppError(500, 'DB_NO_ROW', message);
  return row;
}
