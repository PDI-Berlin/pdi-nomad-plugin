
const test = require('node:test');
const assert = require('node:assert/strict');

const {HallFiles:F} = require(
    '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_details.js'
);

function near(a,b,tolerance=1e-8){
    assert.ok(
        Math.abs(a-b)<tolerance,
        `${a} differs from ${b}`
    );
}

const data40 = `Hall measurement, VdP geometry
Hall sample

contact resistances (Ohm):
A: 2.767E+1
D: 3.186E+1
E: 2.382E+1
H: 2.779E+1

T = 921.58 K (PT100)
current: 50.00 [myA]

I U R(Ohm) sd B(T)

EH DA 3.0533E+0 4.1854E-3 0.0000
AD HE 3.0535E+0 4.0805E-3 0.0000
AH DE 6.9842E+0 4.1131E-3 0.0000
ED HA 6.9843E+0 3.7539E-3 0.0000

EA DH -3.9319E+0 4.2071E-3 0.0000
HD AE -3.9298E+0 4.1965E-3 0.0000
EA DH -3.8956E+0 3.7829E-3 0.1000
HD AE -3.9638E+0 3.9255E-3 0.1000
EA DH -3.9637E+0 4.4126E-3 -0.1000
HD AE -3.8952E+0 3.9850E-3 -0.1000

sheet resistance: 21.9339+/-0.0176 Ohm/sq
Hall resistance: -341.7314+/-20.1666 mOhm/T
2D density [m^-2]: ( n-type) 1.83E+19
mobility [m^2/Vs]: 1.558005E-2
`;

const data120 = `Hall measurement, VdP geometry
Hall sample

T = 309.58 K (PT100)
current: 50.00 [myA]

I U R(Ohm) sd B(T)

EH DA 3.3573E+0 3.5976E-3 0.0000
AD HE 3.3578E+0 3.8084E-3 0.0000
AH DE 7.8101E+0 4.4934E-3 0.0000
ED HA 7.8104E+0 4.1150E-3 0.0000

EA DH -4.4531E+0 4.1754E-3 0.0000
HD AE -4.4527E+0 4.0976E-3 0.0000
EA DH -4.2929E+0 4.2151E-3 0.5000
HD AE -4.6160E+0 4.0542E-3 0.5000
EA DH -4.6178E+0 4.8532E-3 -0.5000
HD AE -4.2895E+0 4.1910E-3 -0.5000

sheet resistance: 24.3575+/-0.0175 Ohm/sq
Hall resistance: -325.7322+/-4.3394 mOhm/T
2D density [m^-2]: ( n-type) 1.92E+19
mobility [m^2/Vs]: 1.337298E-2
`;

test('Real m83366 cfg2 measurement at 40 K',()=>{
    const d=F.parse(
        data40,'m83366_40K_50uA_100mT_cfg2.dat'
    );

    assert.equal(d.rows.length,10);
    assert.equal(d.points.length,3);
    assert.equal(d.contactGeometry.hallValid,true);

    const p=d.points.find(p=>p.b===0.1);
    const n=d.points.find(p=>p.b===-0.1);

    near((p.y-n.y)/0.2,-0.34175);
});

test('Real m83366 cfg2 measurement at 120 K',()=>{
    const d=F.parse(
        data120,'m83366_120K_50uA_500mT_cfg2.dat'
    );

    assert.equal(d.rows.length,10);
    assert.equal(d.points.length,3);
    assert.equal(d.contactGeometry.hallValid,true);

    const p=d.points.find(p=>p.b===0.5);
    const n=d.points.find(p=>p.b===-0.5);

    near(p.y-n.y,-0.3257);

    near(d.ra+d.rb,11.1678);
});

test('Original BFGH geometry remains supported',()=>{
    const map={A:'B',D:'F',E:'G',H:'H'};

    const text=data120.split('\n').map(line=>{
        if(!/^[A-Z]{2} [A-Z]{2} /.test(line))
            return line;

        return line.slice(0,5)
            .replace(/[ADEH]/g,c=>map[c])
            +line.slice(5);
    }).join('\n');

    const d=F.parse(text,'original.dat');

    assert.equal(d.points.length,3);

    const p=d.points.find(p=>p.b===0.5);
    const n=d.points.find(p=>p.b===-0.5);

    near(p.y-n.y,-0.3257);
});

test('Incomplete Hall geometry is not fabricated',()=>{
    const text=data120.split('\n')
        .filter(line=>!line.startsWith('HD AE '))
        .join('\n');

    const d=F.parse(text,'incomplete.dat');

    assert.equal(d.points.length,0);
    assert.equal(d.contactGeometry.hallValid,false);
});
