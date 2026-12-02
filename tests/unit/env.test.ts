/**
 * Teste da precedência de configuração.
 *
 * Este teste existe porque o bug foi real: `loadEnv()` lia apenas os
 * arquivos `.env` / `.env.local` e ignorava `process.env`. No CI — que não
 * tem `.env.local` no repositório, porque o arquivo é ignorado pelo Git —
 * os scripts caíam no default local e conectavam na porta errada. A
 * falha aparecia longe da causa: "Aplicar migrações" reprovava, e a
 * pista estava no carregamento de ambiente, não no SQL.
 *
 * A ordem é o contrato:
 *   `process.env`  >  `.env.local`  >  `.env`
 */

import { describe, expect, it } from 'vitest';
import { mergeEnv } from '../../scripts/lib/env';

describe('Precedência de variáveis de ambiente', () => {
  it('o ambiente real vence o .env.local', () => {
    const merged = mergeEnv(
      { DATABASE_URL: 'postgresql://do-env-file', OUTRO: 'do-env' },
      { DATABASE_URL: 'postgresql://do-env-local', LOCAL: 'local' },
      { DATABASE_URL: 'postgresql://do-processo' },
    );

    expect(merged.DATABASE_URL).toBe('postgresql://do-processo');
  });

  it('o .env.local vence o .env', () => {
    const merged = mergeEnv(
      { DATABASE_URL: 'postgresql://do-env' },
      { DATABASE_URL: 'postgresql://do-env-local' },
      {},
    );

    expect(merged.DATABASE_URL).toBe('postgresql://do-env-local');
  });

  it('sem ambiente real, o .env.local ainda define o valor', () => {
    const merged = mergeEnv({}, { DATABASE_URL: 'postgresql://so-no-local' }, {});

    expect(merged.DATABASE_URL).toBe('postgresql://so-no-local');
  });

  it('chaves diferentes convivem sem se sobrescreverem', () => {
    const merged = mergeEnv(
      { A: '1' },
      { B: '2' },
      { C: '3' },
    );

    expect(merged).toEqual({ A: '1', B: '2', C: '3' });
  });

  it('a precedência não depende da ordem das chaves', () => {
    // A mesma variável nos três arquivos: o ambiente real vence sempre.
    const merged = mergeEnv(
      { X: 'arquivo' },
      { X: 'local' },
      { X: 'processo' },
    );

    expect(merged.X).toBe('processo');
  });
});
