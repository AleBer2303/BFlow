import { MAX_SLUG_ID_LENGTH, toSlugId } from '../slug';
import { toSlugId as fromIndex } from '../../index';

describe('toSlugId (CC-02)', () => {
  it.each([
    ['Salario', 'salario'],
    ['  Arriendo  ', 'arriendo'],
    ['Niño & Ñandú', 'nino_nandu'],
    ['Cuota de préstamo #3', 'cuota_de_prestamo_3'],
    ['---Ahorro---', 'ahorro'],
    ['Plan de datos y baño Ártico', 'plan_de_datos_y_bano_artico'],
    ['💰 Fondo 🚀', 'fondo'],
    ['', ''],
    ['!!!', ''],
  ])('"%s" -> "%s"', (input, expected) => {
    expect(toSlugId(input)).toBe(expected);
  });

  it('truncates long names to MAX_SLUG_ID_LENGTH without trailing underscores so prefixed IDs stay <= 120 chars', () => {
    const longInput = `${'a'.repeat(59)} bbbbbbbbbb ${'c'.repeat(120)}`;
    const slug = toSlugId(longInput);
    expect(slug.length).toBeLessThanOrEqual(MAX_SLUG_ID_LENGTH);
    expect(slug.endsWith('_')).toBe(false);
    expect(`bucket_${slug}_${Date.now().toString(36)}`.length).toBeLessThanOrEqual(120);
    expect(`prov_${slug}_${Date.now().toString(36)}`.length).toBeLessThanOrEqual(120);
  });

  it('se exporta desde el dominio', () => {
    expect(fromIndex).toBe(toSlugId);
  });
});
