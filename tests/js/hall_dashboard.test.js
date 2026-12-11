
const test=require('node:test');
const assert=require('node:assert/strict');
const {Hall,HallFiles}=require(
    '../../src/pdi_nomad_plugin/mbe/pdi_lab/static/sample_details.js'
);

const near=(a,b,t=1e-6)=>
    assert.ok(Math.abs(a-b)<t,`${a} != ${b}`);

const vdp=`Hall measurement, VdP geometry
Hall sample
contact resistances (Ohm):
B: 3.351E+4
F: 2.932E+4
G: 2.871E+4
H: 2.542E+4
16-Apr-26 , 1:02 PM
T = 642.03 K (PT100)
geometry factor: 4.532
current: 50.00 [myA]
I U R(Ohm) sd B(T)
GH FB 3.1520E+3 3.2551E-1 0.0000
BF HG 3.1507E+3 6.6048E-1 0.0000
BH FG 3.4507E+3 2.9864E-1 0.0000
GF HB 3.4500E+3 3.0478E-1 0.0000
GB FH -2.9694E+2 6.6132E-1 0.0000
HF BG -2.9486E+2 2.1802E-1 0.0000
GB FH -2.9133E+2 6.3016E-1 0.8000
HF BG -2.9955E+2 2.4596E-1 0.8000
GB FH -3.0046E+2 6.2247E-1 -0.8000
HF BG -2.9011E+2 2.1009E-1 -0.8000
sheet resistance: 15.0428+/-0.0019 kOhm/sq
Hall resistance: -5.8055+/-0.2947 Ohm/T
2D density [m^-2]: ( n-type) 1.08E+18
mobility [m^2/Vs]: 3.859326E-4
`;

test('Parse real VdP configuration and exact sheet resistance',()=>{
    const d=HallFiles.parse(vdp);
    assert.equal(d.contacts.length,4);
    assert.equal(d.rows.length,10);
    assert.equal(d.points.length,3);
    near(d.current,50);
    near(d.temperature,642.03);
    near(d.sheet.rs,14949.999199,1e-4);
    near(Hall.fit(d.points).slope,-5.803125);
    near(d.software.rs.value,15042.8);
    near(d.software.rs.u,1.9);
    near(d.software.mobility.value,3.859326);
    near(d.software.density.value/1e14,1.08);
});

test('Variable contact count',()=>{
    const d=HallFiles.parse(vdp.replace(
        'F: 2.932E+4','F: 2.932E+4\nA: 1200'
    ));
    assert.equal(d.contacts.length,5);
    assert.equal(d.points.length,3);
});

test('Sweep uses mean of both diagonal configurations',()=>{
    const d=HallFiles.parse(`Hall measurement, Hall-bar geometry
Bsweepdata
current: 50.00 [myA]
B (T) T(K) R (AE DH) (Ohm) sd (Ohm) R (DH EA) (Ohm) sd (Ohm)
0 100 -5000 4 5020 3 -1.2445
0.02 100 -5002 4 5024 3 -1.2445
240 100 -5002 4 5024 3 -1.2445
`);
    assert.equal(d.kind,'sweep');
    assert.equal(d.points.length,3);
    near(d.points[0].y,10);
    near(d.points[0].u,2.5);
    near(d.points[1].y,11);
    assert.equal(d.points[2].b,240);
    assert.ok(d.warnings.length);
});

test('No silent pooling across temperatures or currents',()=>{
    const a=HallFiles.parse(vdp,'a.dat');
    const b=HallFiles.parse(vdp,'b.dat');
    const c=HallFiles.parse(vdp.replace('642.03','100'),'c.dat');
    const d=HallFiles.parse(vdp.replace('50.00','100.00'),'d.dat');
    const groups=HallFiles.groups([a,b,c,d]);
    assert.deepEqual(groups.map(g=>g.length),[2,1,1]);
});

test('Raw paths are relative to archive directory',()=>{
    const e={
        mainfile:'sample/archive.json',
        data:{results:[
            {name:'measurement.dat'},
            {name:'../other.dat'},
            {name:'image.png'}
        ]}
    };
    assert.deepEqual(HallFiles.rawPaths(e),['sample/measurement.dat']);
});

test('Raw file loading is authorized and read-only',async()=>{
    const e={
        upload_id:'upload',
        mainfile:'sample/archive.json',
        data:{results:[{name:'measurement.dat'}]}
    };
    const files=await HallFiles.load('/api/v1',e,async(url,options)=>{
        assert.equal(url,
            '/api/v1/uploads/upload/raw/sample/measurement.dat?compress=false');
        assert.equal(options.credentials,'same-origin');
        assert.equal(options.method,undefined);
        return {
            ok:true,
            arrayBuffer:async()=>new TextEncoder().encode(vdp).buffer
        };
    });
    assert.equal(files.length,1);
    assert.equal(files[0].points.length,3);
});

test('Unsupported format does not invent transport parameters',()=>{
    const d=HallFiles.parse('unknown content');
    assert.equal(d.kind,'unknown');
    assert.equal(d.points.length,0);
    assert.equal(d.sheet,undefined);
});
